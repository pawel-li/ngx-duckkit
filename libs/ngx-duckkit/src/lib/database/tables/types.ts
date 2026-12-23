import type { AsyncDuckDB } from '@duckdb/duckdb-wasm';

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

/** The names of a database and a schema in it. */
export type TableSchema = readonly [database: string, schema: string];

/** What creates a table: the database, and how to run SQL on it. */
export interface TableTarget {
  readonly db: AsyncDuckDB;
  readonly query: (text: string) => Promise<unknown>;
  /** The database and schema to create it in, when that need not be the current one. */
  readonly schema?: TableSchema;
}

/**
 * Where a table comes from: the URL of a file that DuckDB downloads, whose extension gives the
 * format, or a function that gets the file, such as `fromHttp()`.
 */
export type DuckDBTableSource = string | DuckDBTableLoader;

/** The tables to load, by name. */
export type DuckDBTables = Readonly<Record<string, DuckDBTableSource>>;
