import type { AsyncDuckDB, AsyncDuckDBConnection } from '@duckdb/duckdb-wasm';
import { BigIntMode, SqlRow } from '../../core/rows/types';
import {
  SqlRowParser,
  SqlRowParserOptions,
  StandardSchemaV1,
} from '../../core/schema/types';
import { SqlQueryInit } from '../../core/sql/types';
import {
  DuckDBInitContext,
  InstantiateDuckDBOptions,
} from '../instantiate/types';
import { QueryLogEntry } from '../log/types';
import { DuckDBTables } from '../tables/types';

/** Options for {@link provideDuckDB}. */
export interface DuckDBOptions extends InstantiateDuckDBOptions {
  /**
   * Tables to load after DuckDB starts and before the first query, by name: from the URL of a
   * CSV, TSV, Parquet or JSON file, or through `HttpClient` with `fromHttp()`. Queries wait for
   * them. If one fails, they fail with an error that names it, and the next query tries again.
   *
   * A table that already exists, as a database from `instantiate` may have, is replaced. With
   * `storage` it is kept, and not downloaded again. Give an object with the `source` to add a
   * `maxAge`, after which it is, or `incremental()`, with which `refresh()` gets only the rows that
   * changed.
   *
   * @example
   * ```ts
   * tables: {
   *   orders: 'https://example.com/orders.parquet',
   *   regions: fromHttp('/api/regions', { format: 'json' }),
   *   stock: { source: '/api/stock.csv', maxAge: 60 * 60 * 1000 },
   * }
   * ```
   */
  readonly tables?: DuckDBTables | undefined;
  /**
   * Runs once, after `tables` have loaded and before the first query: create other tables,
   * change settings, install extensions. Queries wait for it, and if it fails they fail with its error.
   *
   * It runs in an injection context, so it can call `inject()` before its first `await`. Use the
   * `connection` it receives, not `DuckDB.query()`, which would wait for `init` itself to end.
   */
  readonly init?: ((context: DuckDBInitContext) => unknown) | undefined;
  /** How to return 64-bit integers, `count(*)` included. Defaults to `'number'`. */
  readonly bigint?: BigIntMode | undefined;
  /**
   * Gets an entry for each query that DuckDB ran, once it has ended, also when nobody waits for its
   * result any more. `logQueries` shows them in the console during development. Without a `log`,
   * nothing is logged or measured.
   *
   * **An entry can hold personal data**, in the values, the text and the error. Think of that before
   * you send it anywhere.
   *
   * These are the queries of `sqlResource()`, `tableResource()`, `query()`, `queryArrow()`, `exec()` and `toFile()`.
   * Those of the SQL editor, of `tables`, `refresh()` and `init`, on a connection of your own, and
   * the small ones of the library itself are not logged. Nor is a query that DuckDB never ran.
   *
   * It runs outside Angular's zone. What it throws goes to the `ErrorHandler`, and the query goes on.
   * Run no query in it with `DuckDB`, as that is logged too, without end.
   */
  readonly log?: ((entry: QueryLogEntry) => void) | undefined;
  /**
   * Replaces how the database is started, for example to reuse an `AsyncDuckDB` you already
   * have. The other start-up options (`bundles`, `extensions`, `config`, `storage`, `logger`) are
   * then ignored.
   *
   * The database stays yours: only the connection opened on it is closed when the injector is
   * destroyed or starting fails, so another part of the page can go on using it.
   *
   * It is called again after DuckDB has failed, so do not return the same broken database then. Ending the
   * worker of that is up to you. ngx-duckkit notices when WebAssembly breaks, as queries then fail,
   * but not a worker that crashes, unless the database is from `instantiateDuckDB()`.
   */
  readonly instantiate?: (() => Promise<AsyncDuckDB>) | undefined;
}

/** Where the database is in starting up. */
export type DuckDBStatus = 'idle' | 'loading' | 'ready' | 'error';

/**
 * The Apache Arrow `Table` that {@link DuckDB.queryArrow} gives. It is the type of the `apache-arrow`
 * that DuckDB-WASM comes with, so an app needs no dependency of its own to use it.
 */
export type DuckDBArrowTable = Awaited<
  ReturnType<AsyncDuckDBConnection['query']>
>;

/** Options for {@link DuckDB.query}, {@link DuckDB.queryArrow} and {@link DuckDB.exec}. */
export interface QueryOptions {
  /** Rejects the returned promise with the signal's reason once it aborts. */
  readonly signal?: AbortSignal | undefined;
  /**
   * How long DuckDB may take for the query, in milliseconds. After that, the promise rejects with a
   * `DuckkitError` (`query-timeout`). It counts from when DuckDB gets the query, and not while that
   * waits for DuckDB to start or for the queries before it, which are not its fault. To limit the
   * whole wait, use `signal: AbortSignal.timeout(ms)`.
   *
   * DuckDB cannot stop a query on the connection that all share. So it goes on to its end, writes
   * included, and the queries behind it wait. `DuckDB.restart()` ends it at once.
   */
  readonly timeout?: number | undefined;
  /**
   * The tables that the query writes to, such as `['orders']`, or tuples like
   * `[['analytics', 'orders']]` for tables outside `main`. Each `sqlResource()` that names one of
   * them with `table()` runs its query again once DuckDB has run this one, and in the other tabs
   * too when they share the database. So does the schema tree. A query that fails changes nothing,
   * so they stay as they are, unless it had several statements: DuckDB keeps what those before the
   * one that failed wrote.
   */
  readonly changes?:
    | readonly (string | readonly [string, ...string[]])[]
    | undefined;
  /** Names the query in the `log` of `provideDuckDB()`. */
  readonly debugName?: string | undefined;
}

/** Options for individual queries run inside {@link DuckDB.transaction}. */
export type TransactionQueryOptions = Pick<
  QueryOptions,
  'signal' | 'timeout' | 'debugName'
>;

/** Options for {@link DuckDB.transaction}. */
export interface TransactionOptions {
  /** Tables to notify once `COMMIT` succeeds (locally and across shared OPFS tabs). */
  readonly changes?: QueryOptions['changes'] | undefined;
  /** Aborts the transaction, rolling back uncommitted writes. */
  readonly signal?: AbortSignal | undefined;
}

/**
 * Helper passed to the callback of {@link DuckDB.transaction}, running statements on a dedicated
 * connection with `sql` parameter binding, `SqlQueryError` parsing and optional query logging.
 */
export interface DuckDBTransaction {
  /** The dedicated DuckDB-WASM connection for this transaction. Do not close it or call COMMIT/ROLLBACK on it directly. */
  readonly connection: AsyncDuckDBConnection;
  query<T>(
    input: SqlQueryInit,
    schema: StandardSchemaV1<unknown, T>,
    options?: TransactionQueryOptions & SqlRowParserOptions,
  ): Promise<T[]>;
  query<T>(
    input: SqlQueryInit,
    parse: SqlRowParser<T>,
    options?: TransactionQueryOptions & SqlRowParserOptions,
  ): Promise<T[]>;
  query<T = SqlRow>(
    input: SqlQueryInit,
    options?: TransactionQueryOptions,
  ): Promise<T[]>;
  queryArrow(
    input: SqlQueryInit,
    options?: TransactionQueryOptions,
  ): Promise<DuckDBArrowTable>;
  exec(input: SqlQueryInit, options?: TransactionQueryOptions): Promise<void>;
}
