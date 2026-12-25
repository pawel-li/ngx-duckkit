import type { AsyncDuckDB } from '@duckdb/duckdb-wasm';
import { sqlString } from '../../core/sql/sql';
import { TABLE_READERS } from '../tables/constants';
import { DuckDBTableFormat } from '../tables/types';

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
