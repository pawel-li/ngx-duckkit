import { CsvOptions } from './types';

/** The names that an app can give. With `satisfies`, one that is missing here does not compile. */
export const CSV_OPTIONS = {
  delim: true,
  header: true,
  skip: true,
  names: true,
  types: true,
  columns: true,
  auto_type_candidates: true,
  all_varchar: true,
  sample_size: true,
  decimal_separator: true,
  thousands: true,
  dateformat: true,
  timestampformat: true,
  nullstr: true,
  quote: true,
  escape: true,
  comment: true,
  new_line: true,
  null_padding: true,
  parallel: true,
  strict_mode: true,
  max_line_size: true,
  ignore_errors: true,
  encoding: true,
  compression: true,
  rejects_table: true,
  rejects_scan: true,
} satisfies Record<keyof CsvOptions, true>;

/** The encodings that DuckDB reads without its extension for others, which there is none of for WebAssembly. */
export const DUCKDB_ENCODINGS: readonly string[] = [
  'utf-8',
  'utf-16',
  'latin-1',
];

/** How many of the rows that DuckDB left out are told one by one. */
export const TOLD_ROWS = 10;
