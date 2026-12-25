import type { AsyncDuckDB } from '@duckdb/duckdb-wasm';
import { sqlString } from '../../core/sql/sql';
import { PAGE, PAGE_START, TABLE_READERS } from './constants';
import { DuckDBTableFile, DuckDBTableFormat } from './types';

/**
 * Gives DuckDB a file while `task` runs, under a name of our own, which no file of the app has.
 * The contents move to the worker, which leaves `data` empty.
 */
export async function withFile<T>(
  db: AsyncDuckDB,
  data: Uint8Array,
  task: (path: string) => Promise<T>,
): Promise<T> {
  const path = `ngx-duckkit-${Math.random().toString(36).slice(2)}`;
  await db.registerFileBuffer(path, data);
  try {
    return await task(path);
  } finally {
    // A file that is not dropped must not hide the task's own error.
    await db.dropFile(path).catch(() => undefined);
  }
}

/** What comes after `FROM` to read a file, with more arguments for the reader if any. */
export function tableReader(
  path: string,
  format: DuckDBTableFormat,
  ...options: readonly string[]
): string {
  return `${TABLE_READERS[format]}(${[sqlString(path), ...options].join(', ')})`;
}

/** The format that the extension of a URL's path gives. Throws when it gives none. */
export function formatOf(url: string): DuckDBTableFormat {
  const path = pathOf(url);
  const format = formatIn(path);
  if (format) return format;
  throw new Error(
    `the extension of "${path}" is none of ${Object.keys(TABLE_READERS).join(', ')}. Give the format with fromHttp(url, { format }), or create the table in init.`,
  );
}

/** A URL without its query string, which stays out of messages too, as it may hold a key. */
export function pathOf(url: string): string {
  return url.replace(/[?#].*$/s, '');
}

/** The format that the extension of a file name gives, if it gives one. */
export function formatIn(name: string): DuckDBTableFormat | undefined {
  const extension = /\.([^./]+)$/.exec(name)?.[1]?.toLowerCase() ?? '';
  return Object.hasOwn(TABLE_READERS, extension)
    ? (extension as DuckDBTableFormat)
    : undefined;
}

/**
 * Throws when a web page came in place of the file for a table, as servers of single-page apps send
 * one for any URL that they do not know. Its type alone does not show it: PHP says `text/html` of
 * all that it sends unless told otherwise, also of a CSV file.
 */
export function refusePage(
  url: string,
  type: string | null | undefined,
  data: Uint8Array | undefined,
): void {
  // A decoder leaves out the byte order mark.
  const start = new TextDecoder().decode(data?.subarray(0, 1000));
  if (PAGE_START.test(start) || (isHtml(type) && /^\s*</.test(start)))
    throw new Error(`for "${pathOf(url)}", ${PAGE}`);
}

/** Throws when a server answered with an error, or with a web page in place of DuckDB's own file. */
export function checkAnswer(response: Response): void {
  if (!response.ok)
    throw new Error(`the server answered with status ${response.status}.`);
  if (isHtml(response.headers.get('content-type'))) throw new Error(PAGE);
}

function isHtml(type: string | null | undefined): boolean {
  return /^\s*text\/html\b/i.test(type ?? '');
}

/** Whether a file is JSON without a single row, which does not say what the columns are. */
export function isEmptyArray({ data, format }: DuckDBTableFile): boolean {
  return (
    TABLE_READERS[format] === 'read_json' &&
    data.byteLength < 100 &&
    /^\s*\[\s*\]\s*$/.test(new TextDecoder().decode(data))
  );
}
