import type { DuckDBTableFormat } from 'ngx-duckkit';

/** File extensions, lower case and with their dot, and the DuckDB function that reads each. */
export type FileReaders = Readonly<Record<string, string>>;

/** What `fileImports()` reads. DuckDB downloads its Parquet and JSON readers on first use. */
export const FILE_READERS: FileReaders = {
  '.csv': 'read_csv',
  '.tsv': 'read_csv',
  '.parquet': 'read_parquet',
  '.json': 'read_json',
  '.jsonl': 'read_json',
  '.ndjson': 'read_json',
  // All that the core reads.
} satisfies Readonly<Record<`.${DuckDBTableFormat}`, string>>;

/** The part of a file name from its last dot, in lower case. Empty when there is none. */
export function extensionOf(fileName: string): string {
  return /[\s\S](\.[^.]+)$/.exec(fileName)?.[1].toLowerCase() ?? '';
}

/** A table name for a file: `Q1 Sales (final).csv` gives `q1_sales_final`. */
export function tableNameFor(fileName: string): string {
  const name = fileName
    .slice(0, fileName.length - extensionOf(fileName).length)
    .normalize('NFKD')
    // Only from Latin letters: in other scripts the marks are part of the word.
    .replace(/(\p{Script=Latin})\p{M}+/gu, '$1')
    .normalize('NFC')
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, '_')
    .replace(/^_+|_+$/g, '');
  if (!name) return 'data';
  return /^\p{N}/u.test(name) ? `t_${name}` : name;
}

/** The name, or the first of `name_2`, `name_3`… that is free. DuckDB ignores case in names. */
export function freeName(name: string, taken: readonly string[]): string {
  const used = new Set(taken.map((other) => other.toLowerCase()));
  let free = name;
  for (let n = 2; used.has(free.toLowerCase()); n++) free = `${name}_${n}`;
  return free;
}
