import { Injector, NgZone, runInInjectionContext } from '@angular/core';
import { DUCKKIT_ERROR_CODE } from '../../core/errors/constants';
import { tableToRows } from '../../core/rows/rows';
import { abortable, throwIfAborted } from '../../core/tasks/tasks';
import { AbortSignals } from '../../core/tasks/types';
import { sqlIdentifier, sqlString } from '../../core/sql/sql';
import {
  columnsOf,
  currentSchema,
  findColumn,
  foldCase,
  tableName,
} from '../catalog/catalog';
import { TableTarget } from '../catalog/types';
import {
  csvArguments,
  decodeCsv,
  isCsv,
  readTelling,
  tellRejectedRows,
  typeAskedFor,
  withTypes,
} from '../csv/csv';
import { CsvOptions } from '../csv/types';
import { DuckDBStartError, reasonOf } from '../errors/errors';
import {
  formatIn,
  formatOf,
  isEmptyArray,
  pathOf,
  refusePage,
  tableReader,
  withFile,
} from '../files/files';
import { DuckDBTableFile, DuckDBTableFormat } from '../files/types';
import type { DuckDBInitContext } from '../instantiate/types';
import { TableLoads, readLoads } from '../loads/loads';
import { LoadListener } from '../loads/types';
import { INTEGER_TYPE, LOOK_LIMIT, TEXT_TYPE, WIDE_NUMBER } from './constants';
import {
  DuckDBTableContext,
  DuckDBTableLoader,
  DuckDBTableOptions,
  DuckDBTableSource,
  DuckDBTables,
  StartedTables,
} from './types';

/** One of the `tables` with its options, of which a source alone has none. */
export function optionsOf(
  table: DuckDBTableSource | DuckDBTableOptions,
): DuckDBTableOptions {
  return typeof table === 'object' ? table : { source: table };
}

/**
 * Creates `tables` when DuckDB starts. In a database that is `kept` from one visit to the next,
 * only those that it does not have. It gets the table `newest` past any cache, as a refresh does.
 */
export async function startTables(
  tables: DuckDBTables,
  { db, connection }: DuckDBInitContext,
  injector: Injector,
  signals: AbortSignals,
  kept: boolean,
  newest?: string,
  onLoad?: LoadListener,
): Promise<StartedTables> {
  const all = new Map(
    Object.entries(tables).map(([name, table]) => [name, optionsOf(table)]),
  );
  let missing: ReadonlyMap<string, DuckDBTableOptions> = all;
  let loads = new TableLoads(all, undefined, onLoad);
  let old: string[] = [];
  if (all.size === 0) return { loads, old };

  const target: TableTarget = { db, query: (text) => connection.query(text) };
  if (kept) {
    // The others are from an earlier visit, with what people changed since.
    missing = await abortable(missingTables(all, target), signals);
    loads = await abortable(readLoads(all, target, onLoad), signals);
    old = [...all]
      .filter(
        ([name, options]) => !missing.has(name) && loads.isOld(name, options),
      )
      .map(([name]) => name);
  }
  await loadTables(missing, target, injector, signals, loads, newest);
  // A USE may come later, in init or in a query.
  const schema = await abortable(currentSchema(target), signals);
  const refreshed =
    newest !== undefined && missing.has(newest) ? newest : undefined;
  return { schema, loads, old, refreshed };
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
  newest: string | undefined,
): Promise<void> {
  const loadedAt = Date.now();
  const stop = new AbortController();
  const loading = [...tables].map(([name, options]) => {
    const { source } = options;
    const context: DuckDBTableContext = {
      signal: stop.signal,
      refresh: name === newest,
    };
    const get = context.refresh ? download : lookAt;
    const file: Promise<string | DuckDBTableFile> =
      typeof source === 'string'
        ? get(source, stop.signal)
        : getFile(source, context, injector);
    // One that fails is reported in its turn, or not at all if another failed before it.
    file.catch(() => undefined);
    return { name, file, options };
  });

  try {
    for (const { name, file, options } of loading) {
      try {
        const source = await abortable(file, signals);
        const create = (replaced: () => void) =>
          createTable(
            name,
            source,
            options,
            target,
            signals,
            injector,
            undefined,
            replaced,
          );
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

/**
 * Looks at the start of a file that DuckDB is about to download, and gives its URL. DuckDB makes a
 * table of a web page too when it takes it for CSV; its readers for the other formats refuse one.
 */
async function lookAt(url: string, stopped: AbortSignal): Promise<string> {
  const format = formatIn(pathOf(url));
  if (format !== 'csv' && format !== 'tsv') return url;
  const request = new AbortController();
  const timer = setTimeout(() => request.abort(), LOOK_LIMIT);
  const start = await abortable(startOf(absolute(url), request.signal), [
    request.signal,
    stopped,
  ])
    // DuckDB may get an answer where this got none, and says itself what is wrong with others.
    .catch(() => undefined)
    .finally(() => {
      clearTimeout(timer);
      // A server that knows no ranges is still sending the whole file.
      request.abort();
    });
  if (start) refusePage(url, start.type, start.data);
  return url;
}

/** The first bytes of the file at a URL, with the type that its server gives. */
async function startOf(url: string, signal: AbortSignal) {
  const response = await fetch(url, {
    headers: { range: 'bytes=0-999' },
    signal,
  });
  if (!response.ok) return undefined;
  const chunk = await response.body?.getReader().read();
  return { type: response.headers.get('content-type'), data: chunk?.value };
}

/**
 * The file that a loader gives. Async, so that one that throws at once fails like one that
 * rejects. The loader is the app's code, so it runs inside Angular's zone.
 */
export async function getFile(
  source: DuckDBTableLoader,
  context: DuckDBTableContext,
  injector: Injector,
): Promise<DuckDBTableFile> {
  return injector
    .get(NgZone)
    .run(() => runInInjectionContext(injector, () => source(context)));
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
  const data = new Uint8Array(await response.arrayBuffer());
  refusePage(url, response.headers.get('content-type'), data);
  return { data, format };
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

/**
 * Creates a table from its file, replacing one with its name only once the file has been read.
 * Gives the version that one with `incremental` reaches. With `texts`, the columns keep the types
 * that they have: see {@link keepTypes}. Calls `onReplaced` once the old rows are gone.
 */
export async function createTable(
  name: string,
  source: string | DuckDBTableFile,
  options: DuckDBTableOptions,
  target: TableTarget,
  signals: AbortSignals,
  injector: Injector,
  texts?: Set<string>,
  onReplaced?: () => void,
): Promise<string | undefined> {
  const table = tableName(name, target.schema);
  const create = async (
    path: string,
    format: DuckDBTableFormat,
    csv: CsvOptions | undefined,
    incremental: DuckDBTableOptions['incremental'],
  ) => {
    if (csv && !isCsv(format))
      throw new TypeError(
        `\`csv\` is for CSV files, and this one is ${format}.`,
      );
    const { result, rejected } = await readTelling(
      { ...options, csv },
      target.query,
      async (csv) => {
        const read = (csv?: CsvOptions) =>
          tableReader(path, format, ...csvArguments(csv ?? {}));
        if (incremental)
          return incremental.create(table, read(csv), target, onReplaced);
        // Parquet files say what their types are.
        const rows =
          texts && format !== 'parquet'
            ? await keepTypes(table, read, csv, texts, target)
            : `FROM ${read(csv)}`;
        throwIfAborted(signals);
        await target.query(`CREATE OR REPLACE TABLE ${table} AS ${rows}`);
        onReplaced?.();
        return undefined;
      },
    );
    tellRejectedRows(options, rejected, injector, signals);
    return result;
  };

  const { csv } = options;
  let { incremental } = options;
  if (typeof source === 'string')
    return create(absolute(source), formatOf(source), csv, incremental);

  // DuckDB would make a table of it that has neither rows nor the right columns. A loader that
  // gives the same array twice does this, as the first load emptied it.
  if (source.data.byteLength === 0) throw new Error('the file is empty.');
  // Nor does this one have the columns to check. The next refresh loads the whole table.
  if (isEmptyArray(source)) incremental = undefined;
  const decoded = decodeCsv(source, csv);
  return withFile(target.db, decoded.file.data, (path) => {
    throwIfAborted(signals);
    return create(path, source.format, decoded.csv, incremental);
  });
}

/**
 * A query for the rows of a newer file, with the types that the columns of the table have. DuckDB
 * guesses those of a CSV or JSON file anew each time, and takes text for a column that has one odd
 * value, or none. So a column becomes text only if it was text before: any other keeps its type,
 * and a value that does not fit it is an error. `texts` keeps the names of those that were, for
 * the next time: a column of names may have only digits once.
 *
 * With `csv`, DuckDB gets the types as it reads the file: only then it knows that `3,50` is a
 * number, and leaves out a row that does not fit, with `ignore_errors`.
 */
async function keepTypes(
  table: string,
  read: (csv?: CsvOptions) => string,
  csv: CsvOptions | undefined,
  texts: Set<string>,
  target: TableTarget,
): Promise<string> {
  // None when the app has dropped the table.
  const before = await columnsOf(table, target).catch(() => []);
  for (const { name, type } of before)
    if (TEXT_TYPE.test(type)) texts.add(foldCase(name));

  const guessed =
    before.length > 0 ? await columnsOf(`FROM ${read(csv)}`, target) : [];
  const casts: string[] = [];
  const types: Record<string, string> = {};
  for (const { name, type } of guessed) {
    const old = findColumn(before, name);
    if (
      !old ||
      !TEXT_TYPE.test(type) ||
      texts.has(foldCase(name)) ||
      typeAskedFor(csv, name)
    )
      continue;
    const isInteger = INTEGER_TYPE.test(old.type);
    // DuckDB would round 7.5 as it reads it.
    if (csv) types[name] = isInteger ? WIDE_NUMBER : old.type;
    if (!csv || isInteger) casts.push(castTo(old.type, name));
  }
  const file = read(csv && withTypes(csv, types));
  return casts.length > 0
    ? `SELECT * REPLACE (${casts.join(', ')}) FROM ${file}`
    : `FROM ${file}`;
}

/** Casts a column of text to the type it had, without rounding 7.5 for one of whole numbers. */
function castTo(type: string, name: string): string {
  const { text: column } = sqlIdentifier(name);
  const cast = `CAST(${column} AS ${type})`;
  if (!INTEGER_TYPE.test(type)) return `${cast} AS ${column}`;
  const message = sqlString(
    `the column ${column} has whole numbers, and now also `,
  );
  return `CASE WHEN TRY_CAST(${column} AS DOUBLE) % 1 <> 0 THEN error(${message} || CAST(${column} AS VARCHAR)) ELSE ${cast} END AS ${column}`;
}

/** DuckDB takes a relative URL for a local file, so it needs the page's base URL in front. */
function absolute(url: string): string {
  return URL.canParse(url) ? url : new URL(url, document.baseURI).href;
}
