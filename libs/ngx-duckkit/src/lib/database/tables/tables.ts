import { Injector, runInInjectionContext } from '@angular/core';
import { DUCKKIT_ERROR_CODE } from '../../core/errors/constants';
import { tableToRows } from '../../core/rows/rows';
import { sqlIdentifier } from '../../core/sql/sql';
import { abortable, throwIfAborted } from '../../core/tasks/tasks';
import { AbortSignals } from '../../core/tasks/types';
import { reasonOf } from '../duckdb/errors';
import type { DuckDBInitContext } from '../duckdb/types';
import { withFile } from '../files/files';
import { DuckDBStartError } from '../instantiate/errors';
import { TABLE_READERS } from './constants';
import {
  DuckDBTableContext,
  DuckDBTableFile,
  DuckDBTableFormat,
  DuckDBTableLoader,
  DuckDBTables,
  TableSchema,
  TableTarget,
} from './types';

/**
 * Creates `tables`, replacing those that a failed start left in a database that outlives it.
 *
 * All loaders start at once, so their files download together, and each can call `inject()`.
 * The tables are then created one by one, in the order given. The first that fails ends it,
 * with a {@link DuckDBStartError} that names the table, and aborts the other downloads.
 */
export async function loadTables(
  tables: DuckDBTables,
  database: DuckDBInitContext,
  injector: Injector,
  signals: AbortSignals,
): Promise<void> {
  const stop = new AbortController();
  const context: DuckDBTableContext = {
    signal: stop.signal,
    refresh: false,
  };
  const target: TableTarget = {
    db: database.db,
    query: (text) => database.connection.query(text),
  };
  const loading = Object.entries(tables).map(([name, source]) => {
    const file: Promise<string | DuckDBTableFile> =
      typeof source === 'string'
        ? Promise.resolve(source)
        : getFile(source, context, injector);
    // One that fails is reported in its turn, or not at all if another failed before it.
    file.catch(() => undefined);
    return { name, file };
  });

  try {
    for (const { name, file } of loading) {
      try {
        const source = await abortable(file, signals);
        await abortable(createTable(name, source, target, signals), signals);
      } catch (cause) {
        throw new DuckDBStartError(
          DUCKKIT_ERROR_CODE.START_FAILED,
          `[ngx-duckkit] The table "${name}" did not load: ${reasonOf(cause)}`,
          { cause },
        );
      }
    }
  } finally {
    stop.abort();
  }
}

/** The file that a loader gives. Async, so that one that throws at once fails like one that rejects. */
export async function getFile(
  source: DuckDBTableLoader,
  context: DuckDBTableContext,
  injector: Injector,
): Promise<DuckDBTableFile> {
  return runInInjectionContext(injector, () => source(context));
}

/**
 * Downloads the file at a URL for a refresh. DuckDB would not: it keeps its first download of a
 * URL, and reads that again. `no-cache` has the browser ask the server whether its copy is still
 * the newest.
 */
export async function download(
  url: string,
  signal: AbortSignal,
): Promise<DuckDBTableFile> {
  const format = formatOf(url);
  const response = await fetch(absolute(url), { cache: 'no-cache', signal });
  if (!response.ok)
    throw new Error(`the server answered with status ${response.status}.`);
  return { data: new Uint8Array(await response.arrayBuffer()), format };
}

/** Where a connection creates tables now, which a `USE` changes. */
export async function currentSchema({
  connection,
}: DuckDBInitContext): Promise<TableSchema> {
  const [row] = tableToRows(
    await connection.query(
      'SELECT current_database() AS database, current_schema() AS schema',
    ),
  );
  return [String(row['database']), String(row['schema'])];
}

/** Those of `tables` that the database does not have yet, as one kept from an earlier visit may. */
export async function missingTables(
  tables: DuckDBTables,
  { connection }: DuckDBInitContext,
): Promise<DuckDBTables> {
  const rows = tableToRows(
    await connection.query(
      'SELECT table_name AS name FROM information_schema.tables WHERE table_catalog = current_database() AND table_schema = current_schema()',
    ),
  );
  const existing = new Set(rows.map(({ name }) => foldCase(String(name))));
  return Object.fromEntries(
    Object.entries(tables).filter(([name]) => !existing.has(foldCase(name))),
  );
}

/** A name as DuckDB compares it: only A to Z are the same in both cases, so `Ż` and `ż` differ. */
function foldCase(name: string): string {
  return name.replace(/[A-Z]/g, (letter) => letter.toLowerCase());
}

/** The format that the extension of a URL's path gives. Throws when it gives none. */
export function formatOf(url: string): DuckDBTableFormat {
  // The query string stays out of the message too, as it may hold a key.
  const path = url.replace(/[?#].*$/s, '');
  const format = formatIn(path);
  if (format) return format;
  throw new Error(
    `the extension of "${path}" is none of ${Object.keys(TABLE_READERS).join(', ')}. Give the format with fromHttp(url, { format }), or create the table in init.`,
  );
}

/** The format that the extension of a file name gives, if it gives one. */
export function formatIn(name: string): DuckDBTableFormat | undefined {
  const extension = /\.([^./]+)$/.exec(name)?.[1].toLowerCase() ?? '';
  return Object.hasOwn(TABLE_READERS, extension)
    ? (extension as DuckDBTableFormat)
    : undefined;
}

/** Creates a table from its file, replacing one with its name only once the file has been read. */
export async function createTable(
  name: string,
  source: string | DuckDBTableFile,
  { db, query, schema }: TableTarget,
  signals: AbortSignals,
): Promise<void> {
  const create = (path: string, format: DuckDBTableFormat) =>
    query(
      `CREATE OR REPLACE TABLE ${tableName(name, schema)} AS FROM ${TABLE_READERS[format]}('${path.replaceAll("'", "''")}')`,
    );

  if (typeof source === 'string') {
    await create(absolute(source), formatOf(source));
    return;
  }

  // DuckDB would make a table of it that has neither rows nor the right columns. A loader that
  // gives the same array twice does this, as the first load emptied it.
  if (source.data.byteLength === 0) throw new Error('the file is empty.');
  await withFile(db, source.data, async (path) => {
    throwIfAborted(signals);
    await create(path, source.format);
  });
}

/** Whether a file is JSON without a single row, which does not say what the columns are. */
export function isEmptyArray({ data, format }: DuckDBTableFile): boolean {
  return (
    TABLE_READERS[format] === 'read_json' &&
    data.byteLength < 100 &&
    /^\s*\[\s*\]\s*$/.test(new TextDecoder().decode(data))
  );
}

/** The quoted name of a table, with its schema when that need not be the current one. */
export function tableName(name: string, schema?: TableSchema): string {
  return (schema ? sqlIdentifier(...schema, name) : sqlIdentifier(name)).text;
}

/** DuckDB takes a relative URL for a local file, so it needs the page's base URL in front. */
function absolute(url: string): string {
  return URL.canParse(url) ? url : new URL(url, document.baseURI).href;
}
