import type { AsyncDuckDB, AsyncDuckDBConnection } from '@duckdb/duckdb-wasm';
import { InstantiateDuckDBOptions } from '../instantiate/types';
import { BigIntMode } from '../../core/rows/types';

/** The started database and the connection every query runs on, as {@link DuckDBOptions.init} receives them. */
export interface DuckDBInitContext {
  readonly db: AsyncDuckDB;
  /** The connection every query runs on, so temporary tables and `SET` settings made here stay. */
  readonly connection: AsyncDuckDBConnection;
}

/** Options for {@link provideDuckDB}. */
export interface DuckDBOptions extends InstantiateDuckDBOptions {
  /**
   * Runs once, after DuckDB starts and before the first query: create tables, load files,
   * install extensions. Queries wait for it, and if it fails they fail with its error.
   *
   * It runs in an injection context, so it can call `inject()` before its first `await`.
   */
  readonly init?: (context: DuckDBInitContext) => unknown;
  /** How to return 64-bit integers, `count(*)` included. Defaults to `'number'`. */
  readonly bigint?: BigIntMode;
  /**
   * Replaces how the database is started, for example to reuse an `AsyncDuckDB` you already
   * have. The other start-up options (`bundles`, `config`, `logger`) are then ignored.
   */
  readonly instantiate?: () => Promise<AsyncDuckDB>;
}

/** Where the database is in starting up. */
export type DuckDBStatus = 'idle' | 'loading' | 'ready' | 'error';

/** Options for {@link DuckDB.query}. */
export interface QueryOptions {
  /** Rejects the returned promise with the signal's reason once it aborts. */
  readonly signal?: AbortSignal;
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
