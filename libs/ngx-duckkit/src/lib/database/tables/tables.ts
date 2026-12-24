import { Injector, runInInjectionContext } from '@angular/core';
import { DUCKKIT_ERROR_CODE } from '../../core/errors/constants';
import { tableToRows } from '../../core/rows/rows';
import { abortable, throwIfAborted } from '../../core/tasks/tasks';
import { AbortSignals } from '../../core/tasks/types';
import { currentSchema, foldCase, tableName } from '../catalog/catalog';
import { createWithVersion } from '../changes/changes';
import { reasonOf } from '../duckdb/errors';
import type { DuckDBInitContext } from '../duckdb/types';
import { tableReader, withFile } from '../files/files';
import { DuckDBStartError } from '../instantiate/errors';
import { TableLoads, readLoads } from '../loads/loads';
import { TABLE_READERS } from './constants';
import {
  DuckDBIncrementalRefresh,
  DuckDBTableContext,
  DuckDBTableFile,
  DuckDBTableFormat,
  DuckDBTableLoader,
  DuckDBTableOptions,
  DuckDBTableSource,
  DuckDBTables,
  StartedTables,
  TableTarget,
} from './types';

/** One of the `tables` with its options, of which a source alone has none. */
export function optionsOf(
  table: DuckDBTableSource | DuckDBTableOptions,
): DuckDBTableOptions {
  return typeof table === 'object' ? table : { source: table };
}

/**
 * Creates `tables` when DuckDB starts. In a database that is `kept` from one visit to the next,
 * only those that it does not have.
 */
export async function startTables(
  tables: DuckDBTables,
  { db, connection }: DuckDBInitContext,
  injector: Injector,
  signals: AbortSignals,
  kept: boolean,
): Promise<StartedTables> {
  const all = new Map(
    Object.entries(tables).map(([name, table]) => [name, optionsOf(table)]),
  );
  let missing: ReadonlyMap<string, DuckDBTableOptions> = all;
  let loads = new TableLoads();
  let old: string[] = [];
  if (all.size === 0) return { loads, old };

  const target: TableTarget = { db, query: (text) => connection.query(text) };
  if (kept) {
    // The others are from an earlier visit, with what people changed since.
    missing = await abortable(missingTables(all, target), signals);
    loads = await abortable(readLoads(all, target), signals);
    old = [...all]
      .filter(
        ([name, options]) => !missing.has(name) && loads.isOld(name, options),
      )
      .map(([name]) => name);
  }
  await loadTables(missing, target, injector, signals, loads);
  // A USE may come later, in init or in a query.
  const schema = await abortable(currentSchema(target), signals);
  return { schema, loads, old };
}

/**
 * Creates `tables`, replacing those that a failed start left in a database that outlives it.
 *
 * All loaders start at once, so their files download together, and each can call `inject()`.
 * The tables are then created one by one, in the order given. The first that fails ends it,
 * with a {@link DuckDBStartError} that names the table, and aborts the other downloads.
 */
async function loadTables(
  tables: ReadonlyMap<string, DuckDBTableOptions>,
  target: TableTarget,
  injector: Injector,
  signals: AbortSignals,
  loads: TableLoads,
): Promise<void> {
  const loadedAt = Date.now();
  const stop = new AbortController();
  const context: DuckDBTableContext = {
    signal: stop.signal,
    refresh: false,
  };
  const loading = [...tables].map(([name, options]) => {
    const { source } = options;
    const file: Promise<string | DuckDBTableFile> =
      typeof source === 'string'
        ? Promise.resolve(source)
        : getFile(source, context, injector);
    // One that fails is reported in its turn, or not at all if another failed before it.
    file.catch(() => undefined);
    return { name, file, options };
  });

  try {
    for (const { name, file, options } of loading) {
      try {
        const source = await abortable(file, signals);
        const create = () =>
          createTable(name, source, target, signals, options.incremental);
        await abortable(
          loads.replace(name, options, loadedAt, create),
          signals,
        );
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

/** Those of `tables` that the database does not have yet, as one kept from an earlier visit may. */
export async function missingTables(
  tables: ReadonlyMap<string, DuckDBTableOptions>,
  { query }: TableTarget,
): Promise<Map<string, DuckDBTableOptions>> {
  const rows = tableToRows(
    await query(
      'SELECT table_name AS name FROM information_schema.tables WHERE table_catalog = current_database() AND table_schema = current_schema()',
    ),
  );
  const existing = new Set(rows.map(({ name }) => foldCase(String(name))));
  return new Map([...tables].filter(([name]) => !existing.has(foldCase(name))));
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

/**
 * Creates a table from its file, replacing one with its name only once the file has been read.
 * Gives the version that one with `incremental` reaches.
 */
export async function createTable(
  name: string,
  source: string | DuckDBTableFile,
  target: TableTarget,
  signals: AbortSignals,
  incremental?: DuckDBIncrementalRefresh,
): Promise<string | undefined> {
  const table = tableName(name, target.schema);
  const create = async (path: string, format: DuckDBTableFormat) => {
    const file = tableReader(path, format);
    if (incremental) return createWithVersion(table, file, incremental, target);
    await target.query(`CREATE OR REPLACE TABLE ${table} AS FROM ${file}`);
    return undefined;
  };

  if (typeof source === 'string')
    return create(absolute(source), formatOf(source));

  // DuckDB would make a table of it that has neither rows nor the right columns. A loader that
  // gives the same array twice does this, as the first load emptied it.
  if (source.data.byteLength === 0) throw new Error('the file is empty.');
  // Nor does this one have the columns to check. The next refresh loads the whole table.
  if (isEmptyArray(source)) incremental = undefined;
  return withFile(target.db, source.data, (path) => {
    throwIfAborted(signals);
    return create(path, source.format);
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

/** DuckDB takes a relative URL for a local file, so it needs the page's base URL in front. */
function absolute(url: string): string {
  return URL.canParse(url) ? url : new URL(url, document.baseURI).href;
}
