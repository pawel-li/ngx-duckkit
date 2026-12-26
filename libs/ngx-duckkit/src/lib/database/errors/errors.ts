import { DUCKKIT_ERROR_CODE } from '../../core/errors/constants';
import {
  DuckkitError,
  isDuckkitError as isCoreDuckkitError,
  markErrorPrototype,
  messageOf,
} from '../../core/errors/errors';
import { toSentQuery } from '../../core/sql/sent-query';
import { SqlQuery } from '../../core/sql/types';
import {
  DUCKDB_START_ERROR,
  HARD_SPACES,
  HINTS,
  SQL_QUERY_ERROR,
} from './constants';
import {
  AnyDuckkitError,
  DuckDBErrorReport,
  DuckDBStartErrorCode,
} from './types';

/**
 * Thrown when DuckDB does not start: on the server or in Node (`not-in-browser`), for a bundle
 * without a worker script (`bad-bundle`), when `opfs()` cannot open its file
 * (`storage-unsupported`, `storage-in-use`), or when the worker, the `.wasm` download, opening the
 * database, one of `tables` or `init` failed (`start-failed`), whose `cause` is the original
 * error and whose message is its message, after the name of the table if one failed. For the
 * `.wasm` file it has the URL and what is wrong with it, and a `cause` only if there was an error.
 */
export class DuckDBStartError extends DuckkitError<DuckDBStartErrorCode> {
  override readonly name = 'DuckDBStartError';

  constructor(
    code: DuckDBStartErrorCode,
    message: string,
    options?: ErrorOptions,
  ) {
    super(code, message, options);
    markErrorPrototype(DuckDBStartError.prototype, DUCKDB_START_ERROR);
  }
}

/**
 * Whether a value is a {@link DuckDBStartError}, including errors from another copy of the library
 * where `instanceof` fails.
 */
export function isDuckDBStartError(value: unknown): value is DuckDBStartError {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as { [DUCKDB_START_ERROR]?: unknown })[DUCKDB_START_ERROR] === true
  );
}

/**
 * Whether a value is an error from ngx-duckkit, narrowed to {@link AnyDuckkitError} so checking
 * `error.code` gives access to subclass properties (`position`, `candidates`, `columns`, `issues`).
 * Also works across copies of the library where `instanceof` fails.
 */
export function isDuckkitError(value: unknown): value is AnyDuckkitError {
  return isCoreDuckkitError(value);
}

/** `thrown` as a {@link DuckDBStartError}: as it is if it is one, otherwise as the cause of a `start-failed`. */
export function toStartError(thrown: unknown): DuckDBStartError {
  return isDuckDBStartError(thrown)
    ? thrown
    : new DuckDBStartError(DUCKKIT_ERROR_CODE.START_FAILED, messageOf(thrown), {
        cause: thrown,
      });
}

/** The error of everything that waits for a worker that has failed, and of `DuckDB.error()`. */
export function workerFailed(why: string, cause?: unknown): DuckkitError {
  return new DuckkitError(
    DUCKKIT_ERROR_CODE.WORKER_FAILED,
    `[ngx-duckkit] The DuckDB worker failed: ${why}`,
    { cause },
  );
}

/** The error of a query that took longer than its `timeout`. */
export function queryTimedOut(timeout: number): DuckkitError {
  return new DuckkitError(
    DUCKKIT_ERROR_CODE.QUERY_TIMEOUT,
    `[ngx-duckkit] The query took longer than its timeout of ${timeout} ms.`,
  );
}

/**
 * Thrown when DuckDB rejects a query, such as for a syntax error or a missing table, with the
 * code `query-failed`. `query` is what ran and `cause` the original error. The message is
 * DuckDB's, with the line it points at; the other fields are what DuckDB reports, where it
 * reports them, for example to mark the error in an SQL editor or offer its suggestions.
 */
export class SqlQueryError extends DuckkitError<
  typeof DUCKKIT_ERROR_CODE.QUERY_FAILED
> {
  override readonly name = 'SqlQueryError';
  /** DuckDB's kind of error: `Parser`, `Catalog`, `Binder`, `Conversion`, `Constraint`, `IO` and others. */
  readonly kind: string | undefined;
  /** A narrower kind, where DuckDB gives one: `SYNTAX_ERROR`, `COLUMN_NOT_FOUND`, `MISSING_ENTRY` and others. */
  readonly subtype: string | undefined;
  /**
   * Where in `query.text` DuckDB found the error, as a string index from 0, as `slice()` and
   * editors take it. It can be the text's length, for an error at the end of input.
   */
  readonly position: number | undefined;
  /** The table, column or function that DuckDB could not find. */
  readonly identifier: string | undefined;
  /** What DuckDB suggests in its place, such as a column with a similar name. */
  readonly candidates: readonly string[];

  constructor(
    /** The query that failed, with its parameters. */
    readonly query: SqlQuery,
    cause: unknown,
    /** How much text of ours DuckDB had before that of the query, which `position` leaves out. */
    prefix = '',
  ) {
    const report = readReport(reasonOf(cause), query, prefix);
    super(DUCKKIT_ERROR_CODE.QUERY_FAILED, report.message, { cause });
    markErrorPrototype(SqlQueryError.prototype, SQL_QUERY_ERROR);
    this.kind = report.kind;
    this.subtype = report.subtype;
    this.position = report.position;
    this.identifier = report.identifier;
    this.candidates = report.candidates;
  }
}

/**
 * Whether a value is a {@link SqlQueryError}, including errors from another copy of the library
 * where `instanceof` fails.
 */
export function isSqlQueryError(value: unknown): value is SqlQueryError {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as { [SQL_QUERY_ERROR]?: unknown })[SQL_QUERY_ERROR] === true
  );
}

/** The message of an error from DuckDB, with what it means where that is hard to tell. */
export function reasonOf(thrown: unknown): string {
  const message = messageOf(thrown);
  const hint = HINTS.find(([pattern]) => pattern.test(message))?.[1];
  return hint ? `${message.trim()}\n\n${hint}` : message;
}

/**
 * Reads DuckDB's error message. The connection `DuckDB` opens has DuckDB report errors as JSON
 * (`SET errors_as_json = true`), at times after a prefix such as `Parser Error: `. Otherwise,
 * as on a DuckDB without that setting, it is text such as `Binder Error: Referenced column …`,
 * which gives only the kind.
 */
function readReport(
  message: string,
  query: SqlQuery,
  prefix: string,
): DuckDBErrorReport {
  const brace = message.indexOf('{');
  const json = brace < 0 ? undefined : parseObject(message.slice(brace));
  const kind = json?.['exception_type'];
  const detail = json?.['exception_message'];
  if (typeof kind !== 'string' || typeof detail !== 'string') {
    return {
      message,
      kind: /^([A-Z][A-Za-z ]*?) Error: /.exec(message)?.[1],
      candidates: [],
    };
  }

  const position = positionIn(query, prefix, json?.['position']);
  const candidates = json?.['candidates'];
  return {
    message: `${kind} Error: ${detail}${pointer(query.text, position)}`,
    kind,
    subtype: stringOrUndefined(json?.['error_subtype']),
    position,
    identifier: stringOrUndefined(json?.['name']),
    candidates: typeof candidates === 'string' ? candidates.split(',') : [],
  };
}

function parseObject(text: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === 'object' && value !== null
      ? (value as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

function stringOrUndefined(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

/** Where in the text of the query it is: DuckDB counts in the text that it got, with values in it. */
function positionIn(
  query: SqlQuery,
  prefix: string,
  position: unknown,
): number | undefined {
  if (!/^\d+$/.test(String(position))) return undefined;
  const offset = Number(position);
  if (query.params.length === 0)
    return Math.max(toIndex(prefix + query.text, offset) - prefix.length, 0);
  try {
    const sent = toSentQuery(query);
    const index = toIndex(prefix + sent.text, offset);
    return sent.indexInQuery(Math.max(index - prefix.length, 0));
  } catch {
    return undefined;
  }
}

/**
 * DuckDB counts the position in UTF-8 bytes, after it has put a plain space in place of others,
 * such as the hard ones in text from a web page. JavaScript strings count UTF-16 code units.
 */
function toIndex(text: string, position: number): number {
  const utf8 = new TextEncoder().encode(
    text.replace(HARD_SPACES, (part) => (part.length === 1 ? ' ' : part)),
  );
  return new TextDecoder().decode(utf8.subarray(0, position)).length;
}

/**
 * The line DuckDB points at, with a caret under the position, as DuckDB's text messages end:
 * its JSON report leaves them out.
 */
function pointer(text: string, position: number | undefined): string {
  if (position === undefined) return '';
  const at = Math.max(0, Math.min(position, text.length));
  const start = at === 0 ? 0 : text.lastIndexOf('\n', at - 1) + 1;
  const end = text.indexOf('\n', at);
  const line = text.slice(start, end < 0 ? undefined : end);
  const label = `LINE ${text.slice(0, start).split('\n').length}: `;
  return `\n\n${label}${line}\n${' '.repeat(label.length + at - start)}^`;
}
