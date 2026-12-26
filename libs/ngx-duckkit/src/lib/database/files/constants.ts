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

/** What is wrong with a web page in place of a file. */
export const PAGE =
  'the server answered with a web page (HTML). Many do so for a URL that they do not know, or to have people log in.';

/** How a web page begins, also after spaces or a byte order mark. */
export const PAGE_START = /^\s*<(?:!doctype\s+html|html)\b/i;
