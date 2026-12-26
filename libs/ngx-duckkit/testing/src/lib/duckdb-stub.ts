import {
  DestroyRef,
  inject,
  Injectable,
  Signal,
  signal,
  untracked,
  WritableSignal,
} from '@angular/core';
import {
  DuckDB,
  DUCKKIT_ERROR_CODE,
  DuckDBStartError,
  DuckkitError,
  isDuckDBStartError,
  parseRows,
  sqlIdentifier,
  toSqlQuery,
} from 'ngx-duckkit';
import type {
  DownloadProgress,
  DuckDBStatus,
  QueryOptions,
  RefreshOptions,
  SqlQueryInit,
  SqlRow,
  SqlRowParser,
  SqlRowParserOptions,
  SqlRowSchema,
  StandardSchemaV1,
} from 'ngx-duckkit';
import { describeMatch, matches } from './describe';
import {
  isWorkerFailure,
  TestCall,
  TestRefresh,
  TestRequest,
  toError,
} from './test-call';
import { DuckDBTestingController } from './testing-controller';
import type { DuckDBRequestMatch, DuckDBTestRefresh, StubHost } from './types';

/**
 * What `provideDuckDBStub()` provides: `DuckDB` for the app, and the controller for the test.
 *
 * With `Pick`, which leaves out what is private, this does not compile when `DuckDB` gets a member
 * that is not here, or changes one.
 */
@Injectable()
export class DuckDBStub
  extends DuckDBTestingController
  implements Pick<DuckDB, keyof DuckDB>, StubHost
{
  readonly #status = signal<DuckDBStatus>('idle');
  readonly #sessions = signal(0);
  readonly #error = signal<DuckkitError | undefined>(undefined);
  readonly #download = signal<DownloadProgress | undefined>(undefined);
  readonly #versions = new Map<string, WritableSignal<number>>();
  readonly #loadedAt = new Map<string, WritableSignal<number | undefined>>();
  readonly #refreshing = new Map<string, WritableSignal<boolean>>();
  readonly #refreshCounts = new Map<string, number>();
  readonly #schemaVersion = signal(0);
  /** All calls, in order, also those that have an answer. */
  readonly #calls: TestCall[] = [];
  #destroyed = false;

  readonly status = this.#status.asReadonly();
  readonly sessions = this.#sessions.asReadonly();
  readonly error = this.#error.asReadonly();
  readonly download = this.#download.asReadonly();

  constructor() {
    super();
    inject(DestroyRef).onDestroy(() => {
      this.#destroyed = true;
      // They do not reject, unlike those of DuckDB: a test may end while something loads, and
      // Vitest fails for a rejection that nobody handles.
      for (const call of this.#calls) call.cancel();
    });
  }

  // DuckDB, for the app.

  async query<T = SqlRow>(
    input: SqlQueryInit,
    parserOrOptions?: SqlRowParser<T> | QueryOptions,
    parserOptions?: QueryOptions & SqlRowParserOptions,
  ): Promise<T[]> {
    const [parser, options] = isParser<T>(parserOrOptions)
      ? [parserOrOptions, parserOptions]
      : [undefined, parserOrOptions];
    const request = new TestRequest(this, toSqlQuery(input), options?.changes);
    const rows = (await this.#wait(request, options?.signal)) as SqlRow[];
    return parser
      ? abortWithSignal(
          Promise.resolve(
            parseRows(rows, parser, request.query, parserOptions),
          ),
          options?.signal,
        )
      : (rows as T[]);
  }

  /** Rows are not enough to answer it: an Arrow table has a type for each column. */
  async queryArrow(): Promise<never> {
    throw noDuckDB();
  }

  async exec(
    input: SqlQueryInit,
    { signal, changes }: QueryOptions = {},
  ): Promise<void> {
    await this.#wait(new TestRequest(this, toSqlQuery(input), changes), signal);
  }

  async toFile(
    input: SqlQueryInit,
    name: string,
    { signal }: Pick<QueryOptions, 'signal' | 'timeout'> = {},
  ): Promise<File> {
    const request = new TestRequest(this, toSqlQuery(input), [], name);
    return new File([(await this.#wait(request, signal)) as BlobPart], name);
  }

  async writeToFile(): Promise<never> {
    throw noDuckDB();
  }

  async transaction(): Promise<never> {
    throw noDuckDB();
  }

  async refresh(table: string, options: RefreshOptions = {}): Promise<void> {
    const key = foldCase(table);
    const next = (this.#refreshCounts.get(key) ?? 0) + 1;
    this.#refreshCounts.set(key, next);
    this.#refreshingSignal(key).set(true);
    try {
      await this.#wait(new TestRefresh(this, table, options));
      this.#loadedAtSignal(key).set(Date.now());
    } finally {
      const remaining = (this.#refreshCounts.get(key) ?? 1) - 1;
      this.#refreshCounts.set(key, remaining);
      if (remaining === 0) this.#refreshingSignal(key).set(false);
    }
  }

  lastLoadedAt(table: string): Signal<number | undefined> {
    return this.#loadedAtSignal(foldCase(table)).asReadonly();
  }

  isRefreshing(table: string): Signal<boolean> {
    return this.#refreshingSignal(foldCase(table)).asReadonly();
  }

  restart(): void {
    const status = this.#status();
    if (this.#destroyed || status === 'idle' || status === 'error') return;
    this.failWorker(
      new DuckkitError(
        DUCKKIT_ERROR_CODE.WORKER_FAILED,
        '[ngx-duckkit] DuckDB.restart() ended DuckDB. The next query starts it again.',
      ),
    );
  }

  tableVersion(...parts: [string, ...string[]]): number {
    return this.#version(tableKey(parts))();
  }

  schemaVersion(): number {
    return this.#schemaVersion();
  }

  notifyChanged(
    tables?: readonly (string | readonly [string, ...string[]])[],
  ): void {
    this.beginChange(tables)(true);
  }

  beginChange(
    tables?: readonly (string | readonly [string, ...string[]])[],
  ): (changed: boolean) => void {
    let told = tables?.length === 0;
    const keys = tables?.map(tableKey);
    return (changed) => {
      if (told) return;
      told = true;
      if (changed) this.#changed(keys);
    };
  }

  async database(): Promise<never> {
    throw noDuckDB();
  }

  async connection(): Promise<never> {
    throw noDuckDB();
  }

  /** The SQL editor and `tableResource()` run their queries with this. */
  async withSession(): Promise<never> {
    throw noDuckDB();
  }

  // The controller, for the test.

  match(match: DuckDBRequestMatch): TestRequest[] {
    const found = this.#matching(match);
    for (const request of found) request.found = true;
    return found;
  }

  expectOne(match: DuckDBRequestMatch): TestRequest {
    const found = this.#matching(match);
    const [request] = found;
    if (!request || found.length > 1)
      throw this.#unexpected(
        `one query that matches ${describeMatch(match)}`,
        found,
        ' A component runs its queries when Angular checks it, so call TestBed.tick() first.',
      );
    request.found = true;
    return request;
  }

  expectNone(match: DuckDBRequestMatch): void {
    const found = this.#matching(match);
    if (found.length > 0)
      throw this.#unexpected(
        `no query that matches ${describeMatch(match)}`,
        found,
      );
  }

  expectRefresh(table: string): DuckDBTestRefresh {
    const refresh = this.#open().find(
      (call): call is TestRefresh =>
        call instanceof TestRefresh && foldCase(call.table) === foldCase(table),
    );
    if (!refresh) throw this.#unexpected(`refresh("${table}")`, []);
    refresh.found = true;
    return refresh;
  }

  verify({ ignoreCancelled = false } = {}): void {
    const open = this.#open().filter(
      (call) => call.waiting || !ignoreCancelled,
    );
    if (open.length === 0) return;
    throw new Error(
      `[ngx-duckkit] Expected no open queries, found ${open.length}:${list(open)}\nwhenStable() waits for each that is not cancelled, so answer those first.`,
    );
  }

  changeTables(
    tables?: readonly (string | readonly [string, ...string[]])[],
  ): void {
    this.beginChange(tables)(true);
  }

  setDownload(progress: DownloadProgress | undefined): void {
    this.#assertStatus('setDownload()', 'loading');
    this.#download.set(progress);
  }

  failStart(reason: string | Error = 'failStart() was called.'): void {
    this.#assertStatus('failStart()', 'loading');
    const cause = toError(reason);
    this.#fail(
      isDuckDBStartError(cause)
        ? cause
        : new DuckDBStartError(DUCKKIT_ERROR_CODE.START_FAILED, cause.message, {
            cause,
          }),
    );
  }

  failWorker(reason: string | Error = 'failWorker() was called.'): void {
    this.#assertStatus('failWorker()', 'loading', 'ready');
    // DuckDB may have done a write, and ended before it said so.
    this.changeTables(
      this.#calls.flatMap((call) => (call.waiting ? call.changes : [])),
    );
    const cause = toError(reason);
    this.#fail(
      isWorkerFailure(cause)
        ? cause
        : new DuckkitError(
            DUCKKIT_ERROR_CODE.WORKER_FAILED,
            `[ngx-duckkit] The DuckDB worker failed: ${cause.message}`,
            { cause },
          ),
    );
  }

  answered(
    changed: readonly (string | readonly [string, ...string[]])[],
  ): void {
    if (this.#status() !== 'ready') this.#sessions.update((n) => n + 1);
    this.#status.set('ready');
    this.#download.set(undefined);
    this.changeTables(changed);
  }

  /** Has a call wait for its answer. The first one starts DuckDB, and so does the next after it failed. */
  async #wait(call: TestCall, signal?: AbortSignal): Promise<unknown> {
    signal?.throwIfAborted();
    if (this.#destroyed)
      throw new DuckkitError(
        DUCKKIT_ERROR_CODE.DESTROYED,
        '[ngx-duckkit] DuckDB was used after its injector was destroyed.',
      );
    // The first query may come from a computed(), which must not write signals.
    untracked(() => {
      if (this.#status() === 'ready') return;
      this.#status.set('loading');
      this.#error.set(undefined);
    });
    const onAbort = () => call.cancel(signal?.reason);
    signal?.addEventListener('abort', onAbort, { once: true });
    const cleanup = () => signal?.removeEventListener('abort', onAbort);
    call.answer.then(cleanup, cleanup);
    this.#calls.push(call);
    return call.answer;
  }

  #fail(error: DuckkitError): void {
    this.#status.set('error');
    this.#error.set(error);
    this.#download.set(undefined);
    for (const call of this.#calls) call.reject(error);
  }

  #changed(keys: Iterable<string> = this.#versions.keys()): void {
    for (const key of keys)
      this.#version(foldCase(key)).update((version) => version + 1);
    this.#schemaVersion.update((version) => version + 1);
  }

  #version(key: string): WritableSignal<number> {
    let version = this.#versions.get(key);
    if (!version) this.#versions.set(key, (version = signal(0)));
    return version;
  }

  #loadedAtSignal(key: string): WritableSignal<number | undefined> {
    let loaded = this.#loadedAt.get(key);
    if (!loaded) this.#loadedAt.set(key, (loaded = signal(undefined)));
    return loaded;
  }

  #refreshingSignal(key: string): WritableSignal<boolean> {
    let active = this.#refreshing.get(key);
    if (!active) this.#refreshing.set(key, (active = signal(false)));
    return active;
  }

  #assertStatus(method: string, ...allowed: DuckDBStatus[]): void {
    const status = this.#status();
    if (allowed.includes(status)) return;
    throw new Error(
      `[ngx-duckkit] ${method} works while DuckDB.status() is ${allowed.join(' or ')}, and it is ${status}. DuckDB starts with the first query, and has started once a query has its answer.`,
    );
  }

  /** What a failed expectation says: what was expected, and what there is. */
  #unexpected(expected: string, found: readonly TestCall[], hint = ''): Error {
    const message = `[ngx-duckkit] Expected ${expected}, found`;
    if (found.length > 0)
      return new Error(`${message} ${found.length}:${list(found)}`);
    const open = this.#open();
    return new Error(
      open.length > 0
        ? `${message} none. Open are:${list(open)}`
        : `${message} none. Nothing is open.${hint}`,
    );
  }

  #open(): TestCall[] {
    return this.#calls.filter((call) => call.open);
  }

  #matching(match: DuckDBRequestMatch): TestRequest[] {
    return this.#open().filter(
      (call): call is TestRequest =>
        call instanceof TestRequest && matches(call, match),
    );
  }
}

/** One line for each. */
function list(calls: readonly TestCall[]): string {
  return calls
    .map((call) => `\n- ${call}${call.cancelled ? ' (cancelled)' : ''}`)
    .join('');
}

function noDuckDB(): Error {
  return new Error(
    '[ngx-duckkit] provideDuckDBStub() has no DuckDB for queryArrow(), database(), connection(), tableResource() or the SQL editor. Use provideDuckDBTesting() for this test, which runs a real one.',
  );
}

/** Whether an argument is a schema or a function, and not the options. Copied from the core. */
function isParser<T>(value: unknown): value is SqlRowParser<T> {
  const schema = value as
    | Partial<SqlRowSchema<T> & StandardSchemaV1<unknown, T>>
    | undefined;
  return (
    typeof value === 'function' ||
    typeof schema?.['~standard']?.validate === 'function' ||
    typeof schema?.parse === 'function'
  );
}

/** A name as DuckDB compares it, copied from the core: only A to Z are the same in both cases. */
function foldCase(name: string): string {
  return name.replace(/[A-Z]/g, (letter) => letter.toLowerCase());
}

/** Canonical change key for unqualified or schema/catalog-qualified table names, copied from the core. */
function tableKey(table: string | readonly [string, ...string[]]): string {
  const raw: readonly [string, ...string[]] =
    typeof table === 'string' ? [table] : table;
  const parts: readonly [string, ...string[]] =
    raw.length === 2 && raw[1] !== undefined && foldCase(raw[0]) === 'main'
      ? [raw[1]]
      : raw;
  if (parts.length === 1) {
    const folded = foldCase(parts[0]);
    return folded.startsWith('"') ? sqlIdentifier(folded).text : folded;
  }
  return sqlIdentifier(...(parts.map(foldCase) as [string, ...string[]])).text;
}

/** Rejects with `signal.reason` if `signal` aborts before `promise` settles, cleaning up the listener. */
async function abortWithSignal<T>(
  promise: Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  if (!signal) return promise;
  signal.throwIfAborted();
  let onAbort: (() => void) | undefined;
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => reject(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
  });
  try {
    return await Promise.race([promise, aborted]);
  } finally {
    if (onAbort) signal.removeEventListener('abort', onAbort);
  }
}
