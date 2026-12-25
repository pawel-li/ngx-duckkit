import { sqlIdentifier, sqlString } from '../../core/sql/sql';
import { throwIfAborted } from '../../core/tasks/tasks';
import { AbortSignals } from '../../core/tasks/types';
import {
  columnsOf,
  findColumn,
  foldCase,
  onlyRow,
  tableName,
} from '../catalog/catalog';
import { TableColumn, TableTarget } from '../catalog/types';
import { csvArguments, typeAskedFor, withTypes } from '../csv/csv';
import { CsvOptions } from '../csv/types';
import { TABLE_READERS } from '../files/constants';
import { isEmptyArray, tableReader, withFile } from '../files/files';
import { DuckDBTableFile } from '../files/types';
import { DuckDBIncrementalRefresh, MergedChanges } from '../tables/types';
import { CHANGES, CHANGES_READER_OPTIONS, DELETED, PLACE } from './constants';
import { IncrementalOptions } from './types';

/**
 * Has `DuckDB.refresh()` get only the rows of a table that changed, and merge them into it. For the
 * `incremental` option of one of the `tables` of `provideDuckDB()`; without it, none of this code
 * is in your app.
 *
 * @example
 * ```ts
 * provideDuckDB({
 *   tables: {
 *     orders: {
 *       source: '/api/orders.parquet',
 *       incremental: incremental({
 *         changes: (since) => `/api/orders/changes.json?since=${since}`,
 *         key: 'id',
 *         version: 'updated_at',
 *       }),
 *     },
 *   },
 * });
 * ```
 */
export function incremental(
  options: IncrementalOptions,
): DuckDBIncrementalRefresh {
  const { changes, version } = options;
  return {
    version,
    changes,
    create: (table, file, target, onReplaced) =>
      create(table, file, options, target, onReplaced),
    merge: (name, file, target, signals, csv) =>
      merge(name, file, options, target, signals, csv),
  };
}

async function create(
  table: string,
  file: string,
  { key, version, deleted }: IncrementalOptions,
  target: TableTarget,
  onReplaced?: () => void,
): Promise<string | undefined> {
  const columns = await columnsOf(`FROM ${file}`, target);
  checkColumns([key, version].flat(), columns, 'the file has');
  await target.query(`CREATE OR REPLACE TABLE ${table} AS FROM ${file}`);
  onReplaced?.();
  // Before the next step, as a deleted row may be the last that changed.
  const since = await newestVersion(version, table, columns, target);
  // The server may give this column only with the changes.
  if (deleted && findColumn(columns, deleted))
    await target.query(
      `DELETE FROM ${table} WHERE ${isDeleted(quoted(deleted))}`,
    );
  return since;
}

/**
 * Merges rows that changed on the server into a table: they replace those with the same key, new
 * ones are added, and those marked as deleted go. In one statement, so all of it or nothing.
 *
 * Gives `undefined`, and leaves the table alone, when the changes do not fit its columns, as
 * DuckDB chose their types by the rows that it had. Then the whole table has to be loaded again.
 */
async function merge(
  name: string,
  file: DuckDBTableFile,
  { key, version, deleted }: IncrementalOptions,
  target: TableTarget,
  signals: AbortSignals,
  csv: CsvOptions | undefined,
): Promise<MergedChanges | undefined> {
  if (file.data.byteLength === 0 || isEmptyArray(file))
    return { changed: false, since: undefined };
  return withFile(target.db, file.data, async (path) => {
    throwIfAborted(signals);
    const table = tableName(name, target.schema);
    const columns = await columnsOf(table, target);
    const keys = [key].flat();
    // The table may be from before the app had these options.
    if ([...keys, version].some((name) => !findColumn(columns, name)))
      return undefined;

    const rows = await readChanges(
      path,
      file.format,
      [...keys, version],
      deleted,
      columns,
      target,
      csv,
    );
    if (!rows) return undefined;
    try {
      // Only the last change of each row.
      await target.query(
        `CREATE OR REPLACE TEMP TABLE ${CHANGES} AS SELECT * FROM (${rows}) QUALIFY row_number() OVER (PARTITION BY ${keys.map(quoted).join(', ')} ORDER BY ${quoted(version)} DESC NULLS LAST, ${PLACE} DESC) = 1`,
      );
      await checkKeys(keys, target);
      const since = await newestVersion(version, CHANGES, columns, target);
      const { Count: count } = onlyRow(
        await target.query(mergeInto(table, keys, columns)),
      );
      return { changed: count !== 0, since };
    } finally {
      await target
        .query(`DROP TABLE IF EXISTS ${CHANGES}`)
        .catch(() => undefined);
    }
  });
}

/** The statement that brings a table up to date. Its result is the number of rows that it changed. */
function mergeInto(
  table: string,
  keys: readonly string[],
  columns: readonly TableColumn[],
): string {
  const isKey = new Set(keys.map(foldCase));
  const names = columns.map(({ name }) => quoted(name));
  // The keys are the same, and to set a column with an index, DuckDB writes the whole row again.
  const others = columns
    .filter(({ name }) => !isKey.has(foldCase(name)))
    .map(({ name }) => quoted(name));
  const same = keys.map(quoted).map((key) => `kept.${key} = changed.${key}`);
  const differs = others.map(
    (name) => `kept.${name} IS DISTINCT FROM changed.${name}`,
  );
  const update =
    others.length > 0
      ? `WHEN MATCHED AND (${differs.join(' OR ')}) THEN UPDATE SET ${others.map((name) => `${name} = changed.${name}`).join(', ')}`
      : '';
  return `MERGE INTO ${table} AS kept USING ${CHANGES} AS changed ON ${same.join(' AND ')}
    WHEN MATCHED AND changed.${DELETED} THEN DELETE
    ${update}
    WHEN NOT MATCHED AND NOT changed.${DELETED} THEN INSERT (${names.join(', ')}) VALUES (${names.map((name) => `changed.${name}`).join(', ')})`;
}

/**
 * A query for the rows of a file with changes, as the table has its columns. `undefined` when
 * they do not fit them.
 */
async function readChanges(
  path: string,
  format: DuckDBTableFile['format'],
  required: readonly string[],
  deleted: string | undefined,
  columns: readonly TableColumn[],
  target: TableTarget,
  given: CsvOptions = {},
): Promise<string | undefined> {
  const isJson = TABLE_READERS[format] === 'read_json';
  const { rejects_table, rejects_scan, ...others } = given;
  // A file of a few rows may not show that the first has the names.
  const csv = { header: true, ...others, sample_size: -1 };
  const read = (more?: CsvOptions) =>
    tableReader(
      path,
      format,
      ...(format === 'csv' || format === 'tsv'
        ? csvArguments({ ...csv, ...more })
        : CHANGES_READER_OPTIONS[format]),
    );
  const reader = read();
  const found = await columnsOf(`FROM ${reader}`, target);
  // JSON may leave out what is null, and so what is not deleted.
  const names = deleted && !isJson ? [...required, deleted] : required;
  checkColumns(names, found, 'the changes have');

  const values: string[] = [];
  const fits: string[] = [];
  const texts: string[] = [];
  for (const { name, type } of columns) {
    const source = findColumn(found, name);
    let value = `CAST(NULL AS ${type})`;
    if (source) {
      const column = quoted(source.name);
      value = `file.${column}`;
      if (source.type === type) {
        // As it is.
      } else if (type === 'VARCHAR' && typeAskedFor(given, name)) {
        // The app has given it another type since.
        return undefined;
      } else if (type === 'VARCHAR' && format !== 'parquet') {
        // As it is written: 007 in a column of text is no number, nor is a day there a DATE.
        texts.push(source.name);
        value = `written.${column}`;
      } else {
        fits.push(fitsInto(type, value, source.type));
        value = `CAST(${value} AS ${type})`;
      }
    } else if (!isJson) {
      // The server gives other columns now.
      return undefined;
    }
    values.push(`${value} AS ${quoted(name)}`);
  }

  // Both leave out the same rows with `ignore_errors`: DuckDB guessed the other types by every row,
  // and those that the app gives are in both.
  let written = '';
  if (texts.length > 0) {
    const types = texts.map((name) => `${sqlString(name)}: 'VARCHAR'`);
    const asText = isJson
      ? tableReader(path, format, `columns = {${types.join(', ')}}`)
      : read(
          withTypes(
            csv,
            Object.fromEntries(texts.map((name) => [name, 'VARCHAR'])),
          ),
        );
    written = ` POSITIONAL JOIN ${asText} AS written`;
  }
  if (fits.length > 0) {
    const { fit } = await target
      .query(
        `SELECT bool_and(${fits.join(' AND ')}) AS fit FROM ${reader} AS file${written}`,
      )
      // Some types have no cast at all, which is an error also with TRY_CAST.
      .then(onlyRow, () => ({ fit: false }));
    // Without rows it is null.
    if (fit === false) return undefined;
  }

  const mark = deleted && findColumn(found, deleted);
  values.push(
    `${mark ? isDeleted(`file.${quoted(mark.name)}`) : 'false'} AS ${DELETED}`,
    `row_number() OVER () AS ${PLACE}`,
  );
  // Here only, as DuckDB notes the rows that it leaves out each time that it reads the file.
  const last = read({ rejects_table, rejects_scan });
  return `SELECT ${values.join(', ')} FROM ${last} AS file${written}`;
}

/** Whether a value stays the same in a column of another type: 7 as DOUBLE does, 7.5 as BIGINT does not. */
function fitsInto(type: string, value: string, from: string): string {
  // The type of a column that had nothing but null.
  if (type === 'JSON') return `${value} IS NULL`;
  return `TRY_CAST(TRY_CAST(${value} AS ${type}) AS ${from}) IS NOT DISTINCT FROM ${value}`;
}

/** Throws when a file has no column with one of `names`, which is a mistake in the options. */
function checkColumns(
  names: readonly string[],
  columns: readonly TableColumn[],
  subject: string,
): void {
  const missing = names.find((name) => !findColumn(columns, name));
  if (missing === undefined) return;
  const there = columns.map(({ name }) => name).join(', ');
  throw new Error(
    `${subject} no column "${missing}", which \`incremental\` names, only ${there}.`,
  );
}

/** Throws when a change has no key, as it would then be added again each time. */
async function checkKeys(
  keys: readonly string[],
  { query }: TableTarget,
): Promise<void> {
  const missing = keys.map((key) => `${quoted(key)} IS NULL`).join(' OR ');
  const { count } = onlyRow(
    await query(`SELECT count(*) AS count FROM ${CHANGES} WHERE ${missing}`),
  );
  if (count !== 0)
    throw new Error(`some of the changes have no "${keys.join('" or "')}".`);
}

/** The highest version in a table, as text for the server: a time as in ISO 8601, in UTC. */
async function newestVersion(
  version: string,
  table: string,
  columns: readonly TableColumn[],
  { query }: TableTarget,
): Promise<string | undefined> {
  const newest = `max(${quoted(version)})`;
  const isTime = findColumn(columns, version)?.type.startsWith('TIMESTAMP');
  // Not by a cast of a TIMESTAMPTZ, which needs an extension.
  const text = isTime
    ? `strftime(make_timestamp(epoch_us(${newest})), '%Y-%m-%dT%H:%M:%S.%fZ')`
    : `CAST(${newest} AS VARCHAR)`;
  const { since } = onlyRow(
    await query(`SELECT ${text} AS since FROM ${table}`),
  ) as { since: string | null };
  return since ?? undefined;
}

/** Whether a column marks its row as deleted: with `true`, `1`, or when that was. */
function isDeleted(column: string): string {
  return `coalesce(CAST(${column} AS VARCHAR) NOT IN ('', 'false', '0', '0.0'), false)`;
}

function quoted(name: string): string {
  return sqlIdentifier(name).text;
}
