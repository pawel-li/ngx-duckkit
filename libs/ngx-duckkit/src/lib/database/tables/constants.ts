import { DuckDBTableFormat } from './types';

/** The DuckDB function that reads each format. DuckDB downloads its Parquet and JSON readers on first use. */
export const TABLE_READERS: Readonly<Record<DuckDBTableFormat, string>> = {
  csv: 'read_csv',
  tsv: 'read_csv',
  parquet: 'read_parquet',
  json: 'read_json',
  jsonl: 'read_json',
  ndjson: 'read_json',
};
