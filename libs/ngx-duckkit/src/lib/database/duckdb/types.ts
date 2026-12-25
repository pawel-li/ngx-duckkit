import type { AsyncDuckDB, AsyncDuckDBConnection } from '@duckdb/duckdb-wasm';
import { InstantiateDuckDBOptions } from '../instantiate/types';
import { BigIntMode, SqlColumn, SqlRow } from '../../core/rows/types';
import { SqlQueryInit } from '../../core/sql/types';
import { TaskQueue } from '../../core/tasks/tasks';
import { DuckDBTables, StartedTables } from '../tables/types';

/** The started database and the connection every query runs on, as {@link DuckDBOptions.init} receives them. */
export interface DuckDBInitContext {
  readonly db: AsyncDuckDB;
  /** The connection every query runs on, so temporary tables and `SET` settings made here stay. */
  readonly connection: AsyncDuckDBConnection;
}

/** A started database, with what `DuckDB` needs to run queries on it. */
export interface DuckDBSession extends DuckDBInitContext, StartedTables {
  /** Hands queries to the worker one at a time, so those aborted while they wait never reach it. */
  readonly queue: TaskQueue;
  /** Aborts when the worker fails; `undefined` for a database `instantiateDuckDB()` did not start. */
  readonly failure: AbortSignal | undefined;
}

/** Options for {@link provideDuckDB}. */
export interface DuckDBOptions extends InstantiateDuckDBOptions {
  /**
   * Tables to load after DuckDB starts and before the first query, by name: from the URL of a
   * CSV, TSV, Parquet or JSON file, or through `HttpClient` with `fromHttp()`. Queries wait for
   * them. If one fails, they fail with an error that names it, and the next query tries again.
   *
   * A table that already exists, as a database from `instantiate` may have, is replaced. With
   * `storage` it is kept, and not downloaded again. Give an object with the `source` to add a
   * `maxAge`, after which it is, or what `refresh()` needs to get only the rows that changed.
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
  readonly tables?: DuckDBTables;
  /**
   * Runs once, after `tables` have loaded and before the first query: create other tables,
   * change settings, install extensions. Queries wait for it, and if it fails they fail with its error.
   *
   * It runs in an injection context, so it can call `inject()` before its first `await`. Use the
   * `connection` it receives, not `DuckDB.query()`, which would wait for `init` itself to end.
   */
  readonly init?: (context: DuckDBInitContext) => unknown;
  /** How to return 64-bit integers, `count(*)` included. Defaults to `'number'`. */
  readonly bigint?: BigIntMode;
  /**
   * Replaces how the database is started, for example to reuse an `AsyncDuckDB` you already
   * have. The other start-up options (`bundles`, `extensions`, `config`, `storage`, `logger`) are
   * then ignored.
   *
   * The database stays yours: only the connection opened on it is closed when the injector is
   * destroyed or starting fails, so another part of the page can go on using it.
   */
  readonly instantiate?: () => Promise<AsyncDuckDB>;
}

/** Where the database is in starting up. */
export type DuckDBStatus = 'idle' | 'loading' | 'ready' | 'error';

/** Options for {@link DuckDB.query}. */
export interface QueryOptions {
  /** Rejects the returned promise with the signal's reason once it aborts. */
  readonly signal?: AbortSignal;
  /**
   * The tables that the query writes to, such as `['orders']`. Each `sqlResource()` that names one
   * of them with `table()` runs its query again once DuckDB has run this one, and in the other
   * tabs too when they share the database. A query that fails changes nothing, so they stay as
   * they are, unless it had several statements: DuckDB keeps what those before the one that failed
   * wrote.
   */
  readonly changes?: readonly string[];
}

/** @internal The rows of a query with their columns, which are there also without rows. */
export interface SeparateResult {
  readonly rows: SqlRow[];
  readonly columns: readonly SqlColumn[];
}

/** @internal What `DuckDB.separateConnection()` gives. */
export interface SeparateConnection {
  /**
   * Runs text without parameters, one at a time. The signal also stops the query in the worker,
   * except one that cannot run in steps, such as with `RETURNING`, with an ENUM inside a
   * list, or in a transaction.
   */
  query(
    input: SqlQueryInit,
    options?: Pick<QueryOptions, 'signal'>,
  ): Promise<SeparateResult>;
  /** Closes the connection, which rolls back what is open. */
  close(): void;
}

/** What `SqlQueryError` reads from DuckDB's error message. */
export interface DuckDBErrorReport {
  readonly message: string;
  readonly kind?: string;
  readonly subtype?: string;
  readonly position?: number;
  readonly identifier?: string;
  readonly candidates: readonly string[];
}
