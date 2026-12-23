import { DuckDBTableFormat } from '../tables/types';

/** How DuckDB writes each format, and the MIME type of its files. */
export const FILE_WRITERS: Readonly<
  Record<DuckDBTableFormat, { readonly options: string; readonly type: string }>
> = {
  csv: { options: 'FORMAT csv, HEADER', type: 'text/csv' },
  tsv: {
    options: `FORMAT csv, HEADER, DELIMITER '\t'`,
    type: 'text/tab-separated-values',
  },
  parquet: {
    options: 'FORMAT parquet',
    type: 'application/vnd.apache.parquet',
  },
  json: { options: 'FORMAT json, ARRAY', type: 'application/json' },
  jsonl: { options: 'FORMAT json', type: 'application/x-ndjson' },
  ndjson: { options: 'FORMAT json', type: 'application/x-ndjson' },
};

/** What goes before a query to write its rows to a file. */
export const COPY_PREFIX = 'COPY (';
