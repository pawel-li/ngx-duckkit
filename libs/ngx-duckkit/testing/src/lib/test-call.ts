import {
  DUCKKIT_ERROR_CODE,
  DuckDBStartError,
  DuckkitError,
  isDuckkitError,
  SqlQueryError,
  toSqlQuery,
} from 'ngx-duckkit';
import type { RefreshOptions, SqlQuery } from 'ngx-duckkit';
import { OPAQUE, SEVERAL } from './constants';
import { describeQuery } from './describe';
import type {
  DuckDBQueryErrorInit,
  DuckDBTestRefresh,
  DuckDBTestRequest,
  StubHost,
} from './types';

/** A call to the stub, which waits until the test answers it. */
export abstract class TestCall {
  /** Whether the test has it, to answer it or not. */
  found = false;
  readonly answer: Promise<unknown>;
  #state: 'waiting' | 'answered' | 'cancelled' = 'waiting';
  #resolve!: (answer: unknown) => void;
  #reject!: (reason: unknown) => void;

  constructor(
    protected readonly host: StubHost,
    /** The tables that it writes to. */
    readonly changes: readonly (string | readonly [string, ...string[]])[] = [],
  ) {
    this.answer = new Promise((resolve, reject) => {
      this.#resolve = resolve;
      this.#reject = reject;
    });
  }

  /** What messages call it. */
  abstract toString(): string;

  get waiting(): boolean {
    return this.#state === 'waiting';
  }

  get cancelled(): boolean {
    return this.#state === 'cancelled';
  }

  /** Whether `verify()` still reports it. */
  get open(): boolean {
    return !this.found && this.#state !== 'answered';
  }

  /** Rejects with the reason of its signal. Without one, it stays as it is. */
  cancel(reason?: unknown): void {
    if (!this.waiting) return;
    this.#state = 'cancelled';
    if (reason !== undefined) this.#reject(reason);
  }

  /** Rejects, if it still waits. */
  reject(error: Error): void {
    if (!this.waiting) return;
    this.#state = 'answered';
    this.#reject(error);
  }

  protected resolve(answer?: unknown): void {
    this.#state = 'answered';
    this.#resolve(answer);
  }

  protected assertWaiting(): void {
    if (this.waiting) return;
    throw new Error(
      `[ngx-duckkit] Cannot answer ${this}: it ${this.cancelled ? 'was cancelled' : 'has its answer already'}.`,
    );
  }

  /** Whether `reason` says that DuckDB itself failed. Then all calls get it, with the status. */
  protected failsForAll(reason: unknown): boolean {
    if (reason instanceof DuckDBStartError) this.host.failStart(reason);
    else if (isWorkerFailure(reason)) this.host.failWorker(reason);
    else return false;
    return true;
  }
}

/** A call to `DuckDB.query()` or `DuckDB.exec()` or, with the name of a file, to `DuckDB.toFile()`. */
export class TestRequest extends TestCall implements DuckDBTestRequest {
  constructor(
    host: StubHost,
    readonly query: SqlQuery,
    changes?: readonly (string | readonly [string, ...string[]])[],
    readonly file: string | undefined = undefined,
  ) {
    super(host, changes);
  }

  flush(answer: readonly object[] | BlobPart = []): void {
    this.assertWaiting();
    const rows = Array.isArray(answer);
    if (rows === (this.file !== undefined))
      throw new Error(
        `[ngx-duckkit] Cannot answer ${this}: flush() takes ${rows ? 'the contents of the file, such as its text' : 'an array of rows'}.`,
      );
    this.host.answered(this.changes);
    // Copies, so that what the app does to its rows does not change those of the test.
    this.resolve(rows ? answer.map((row: object) => ({ ...row })) : answer);
  }

  error(reason: string | DuckDBQueryErrorInit | Error): void {
    this.assertWaiting();
    if (this.failsForAll(reason)) return;
    this.host.answered(
      hasSeveralStatements(this.query.text) ? this.changes : [],
    );
    this.reject(
      reason instanceof Error ? reason : toQueryError(this.query, reason),
    );
  }

  toString(): string {
    const query = describeQuery(this.query);
    return this.file === undefined ? query : `toFile("${this.file}"): ${query}`;
  }
}

/** A call to `DuckDB.refresh()`. */
export class TestRefresh extends TestCall implements DuckDBTestRefresh {
  constructor(
    host: StubHost,
    readonly table: string,
    readonly options: RefreshOptions,
  ) {
    super(host);
  }

  flush(): void {
    this.assertWaiting();
    this.host.answered([this.table]);
    this.resolve();
  }

  error(reason: string | Error): void {
    this.assertWaiting();
    if (this.failsForAll(reason)) return;
    this.host.answered([]);
    const cause = toError(reason);
    this.reject(
      new DuckkitError(
        DUCKKIT_ERROR_CODE.REFRESH_FAILED,
        `[ngx-duckkit] The table "${this.table}" did not refresh: ${cause.message}`,
        { cause },
      ),
    );
  }

  toString(): string {
    return `refresh("${this.table}")`;
  }
}

export function toError(reason: string | Error): Error {
  return typeof reason === 'string' ? new Error(reason) : reason;
}

export function isWorkerFailure(reason: unknown): reason is DuckkitError {
  return (
    isDuckkitError(reason) && reason.code === DUCKKIT_ERROR_CODE.WORKER_FAILED
  );
}

/** The fields as DuckDB reports them, from which `SqlQueryError` reads them again. */
function toQueryError(
  query: SqlQuery,
  reason: string | DuckDBQueryErrorInit,
): SqlQueryError {
  if (typeof reason === 'string')
    return new SqlQueryError(query, new Error(reason));
  const { kind, message, subtype, position, identifier, candidates } = reason;
  const at = position === undefined ? undefined : Math.max(0, position);
  const report = {
    exception_type: kind,
    exception_message: message,
    error_subtype: subtype,
    // DuckDB counts bytes of UTF-8.
    position:
      at === undefined
        ? undefined
        : new TextEncoder().encode(query.text.slice(0, at)).length,
    name: identifier,
    candidates: candidates?.join() || undefined,
  };
  const error = new SqlQueryError(
    toSqlQuery(query.text),
    new Error(JSON.stringify(report)),
  );
  return Object.assign(error, { query });
}

function hasSeveralStatements(text: string): boolean {
  return SEVERAL.test(maskSql(text));
}

function maskSql(text: string): string {
  let masked = '';
  const opaque = new RegExp(OPAQUE);
  for (let match; (match = opaque.exec(text)); ) {
    const { 0: part, index } = match;
    const comment = part.startsWith('/*');
    const end = comment ? commentEnd(text, index) : index + part.length;
    const blank = comment || part.startsWith('--');
    masked +=
      text.slice(masked.length, index) +
      (blank ? ' ' : '_').repeat(end - index);
    opaque.lastIndex = end;
  }
  return masked + text.slice(masked.length);
}

function commentEnd(text: string, from: number): number {
  let depth = 0;
  for (const { 0: edge, index } of text.slice(from).matchAll(/\/\*|\*\//g)) {
    depth += edge === '/*' ? 1 : -1;
    if (depth === 0) return from + index + edge.length;
  }
  return text.length;
}
