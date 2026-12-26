import { DuckDBTableFormat } from '../files/types';

/** Has DuckDB look at every row before it says what the types are, not only at the first ones. */
const EVERY_ROW = 'sample_size = -1';

/** How to read a file with changes, other than CSV. */
export const CHANGES_READER_OPTIONS: Readonly<
  Record<Exclude<DuckDBTableFormat, 'csv' | 'tsv'>, readonly string[]>
> = {
  parquet: [],
  json: [EVERY_ROW],
  jsonl: [EVERY_ROW],
  ndjson: [EVERY_ROW],
};

/** The table that holds the changes while they are merged. */
export const CHANGES = 'temp.main.ngx_duckkit_changes';
/** Its columns next to those of the app's table: whether the row is deleted, and its place in the file. */
export const DELETED = 'ngx_duckkit_deleted';
export const PLACE = 'ngx_duckkit_place';
