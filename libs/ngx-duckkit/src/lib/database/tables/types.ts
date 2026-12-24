import type { AsyncDuckDB } from '@duckdb/duckdb-wasm';
import { ArrowTable } from '../../core/rows/types';
import { TableSchema } from '../catalog/types';
import type { TableLoads } from '../loads/loads';

/** The file formats a table loads from. `csv` and `tsv` are read alike, as are the JSON ones. */
export type DuckDBTableFormat =
  | 'csv'
  | 'tsv'
  | 'parquet'
  | 'json'
  | 'jsonl'
  | 'ndjson';

/** A file for DuckDB to make a table from, as a {@link DuckDBTableLoader} returns it. */
export interface DuckDBTableFile {
  /** The contents. They move to the worker, which leaves this array empty, so give a new one each time. */
  readonly data: Uint8Array;
  readonly format: DuckDBTableFormat;
}

/** What a {@link DuckDBTableLoader} receives. */
export interface DuckDBTableContext {
  /** Aborts when the file is no longer needed: another table failed, or the injector was destroyed. */
  readonly signal: AbortSignal;
  /**
   * Whether `DuckDB.refresh()` asks for the file, and not the start of DuckDB: then get it past
   * any cache, as `fromHttp()` does.
   */
  readonly refresh: boolean;
}

/**
 * Gets the file for a table. It runs in an injection context, so it can call `inject()` before
 * its first `await`, and at the same time as the loaders of the other tables.
 */
export type DuckDBTableLoader = (
  context: DuckDBTableContext,
) => Promise<DuckDBTableFile>;

/** What creates a table: the database, and how to run SQL on it. */
export interface TableTarget {
  readonly db: AsyncDuckDB;
  readonly query: (text: string) => Promise<ArrowTable>;
  /** The database and schema to create it in, when that need not be the current one. */
  readonly schema?: TableSchema;
}

/**
 * Where a table comes from: the URL of a file that DuckDB downloads, whose extension gives the
 * format, or a function that gets the file, such as `fromHttp()`.
 */
export type DuckDBTableSource = string | DuckDBTableLoader;

/** How `DuckDB.refresh()` gets only what changed: see {@link DuckDBTableOptions.incremental}. */
export interface DuckDBIncrementalRefresh {
  /**
   * Where the rows come from that changed since the last time. `since` is the highest value of
   * `version` that came from the server, as text: a time as `2026-12-23T10:00:00.000000Z`. It runs
   * in an injection context, as a {@link DuckDBTableLoader} does.
   *
   * Give whole rows, with the columns of the table. An empty array or an empty response means that
   * nothing changed. Rows that did not change do no harm, so the server had better give those
   * with `version >= since` than miss one.
   */
  readonly changes: (since: string) => DuckDBTableSource;
  /** The column, or the columns, that tell the rows apart. */
  readonly key: string | readonly string[];
  /** The column that grows with every change of a row: a number from the server, or a time in UTC. */
  readonly version: string;
  /**
   * The column that marks a row as deleted on the server, with `true`, `1` or a time. Without it,
   * a row that is gone from the server stays until the whole table is loaded again.
   */
  readonly deleted?: string;
}

/** A table with more than its source: see {@link DuckDBTables}. */
export interface DuckDBTableOptions {
  readonly source: DuckDBTableSource;
  /**
   * For a table that `storage` keeps: how old it may be when DuckDB starts, in milliseconds. An
   * older one is refreshed at once, while queries go on with the rows that are there. When that
   * fails, the error goes to Angular's `ErrorHandler`. Offline, it waits for a connection.
   */
  readonly maxAge?: number;
  /** Has `DuckDB.refresh()` get only the rows that changed, and merge them into the table. */
  readonly incremental?: DuckDBIncrementalRefresh;
}

/** The tables to load, by name. */
export type DuckDBTables = Readonly<
  Record<string, DuckDBTableSource | DuckDBTableOptions>
>;

/** What is known of `tables` once they are there. */
export interface StartedTables {
  /** Where they are, if there are any. */
  readonly schema?: TableSchema;
  readonly loads: TableLoads;
  /** The names of those from an earlier visit that are older than their `maxAge`. */
  readonly old: readonly string[];
}
