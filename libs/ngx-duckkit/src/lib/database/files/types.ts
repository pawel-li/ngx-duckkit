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
