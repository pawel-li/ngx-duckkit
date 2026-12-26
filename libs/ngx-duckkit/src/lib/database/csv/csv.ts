import {
  ErrorHandler,
  Injector,
  NgZone,
  runInInjectionContext,
} from '@angular/core';
import { tableToRows } from '../../core/rows/rows';
import { literalOf, plainValue } from '../../core/sql/literals';
import { sqlString, toSqlQuery } from '../../core/sql/sql';
import { SqlParam, SqlQuery } from '../../core/sql/types';
import { AbortSignals } from '../../core/tasks/types';
import { foldCase, onlyRow } from '../catalog/catalog';
import { TableTarget } from '../catalog/types';
import { tableReader } from '../files/files';
import { DuckDBTableFile, DuckDBTableFormat } from '../files/types';
import { CSV_OPTIONS, DUCKDB_ENCODINGS, TOLD_ROWS } from './constants';
import { CsvLoadOptions, CsvOptions, RejectedRow, RejectedRows } from './types';

/**
 * DuckDB's `read_csv()` with typed options, for your own SQL. Each value becomes a literal, and a
 * name that is no option is an error.
 *
 * @example
 * ```ts
 * const file = readCsv('https://example.com/ceny.csv', { delim: ';', decimal_separator: ',' });
 * await duckdb.exec(sql`CREATE TABLE prices AS FROM ${file}`);
 * ```
 */
export function readCsv(file: string, options: CsvOptions = {}): SqlQuery {
  return toSqlQuery(tableReader(file, 'csv', ...csvArguments(options)));
}

export function isCsv(format: DuckDBTableFormat): boolean {
  return format === 'csv' || format === 'tsv';
}

/** The options as arguments for `read_csv()`. */
export function csvArguments(options: CsvOptions): string[] {
  const given = Object.entries(options).filter(
    // DuckDB takes no `{}` for "no types".
    ([, value]) => value != null && !isEmptyRecord(value),
  );
  for (const [name] of given)
    if (!Object.hasOwn(CSV_OPTIONS, name))
      throw new TypeError(
        `"${name}" is no option for a CSV file. There are ${Object.keys(CSV_OPTIONS).join(', ')}.`,
      );
  // DuckDB fails on both with "vector".
  if (options.types && options.columns)
    throw new TypeError(
      'a CSV file takes `types` or `columns`, not both: `columns` has the types of all.',
    );
  if (options.encoding && !isDuckDBEncoding(options.encoding))
    throw new TypeError(
      `DuckDB-WASM does not read the encoding "${options.encoding}", only ${DUCKDB_ENCODINGS.join(', ')}. Load the file with fromHttp(), which has it in memory, or make it UTF-8 with a TextDecoder first.`,
    );
  return given.map(([name, value]) => `${name} = ${literal(value)}`);
}

function isDuckDBEncoding(encoding: string): boolean {
  return DUCKDB_ENCODINGS.includes(encoding.toLowerCase());
}

function isEmptyRecord(value: unknown): boolean {
  return (
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.keys(value as object).length === 0
  );
}

function literal(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(literal).join(', ')}]`;
  if (typeof value === 'object' && value !== null) {
    const fields = Object.entries(value).map(
      ([name, type]) => `${sqlString(name)}: ${literal(type)}`,
    );
    return `{${fields.join(', ')}}`;
  }
  if (typeof value === 'function' || typeof value === 'symbol')
    throw new TypeError(`a CSV option cannot be a ${typeof value}.`);
  return literalOf(plainValue(value as SqlParam));
}

/** The options with other types for some columns. DuckDB takes no name twice, nor in another case. */
export function withTypes(
  csv: CsvOptions,
  types: Readonly<Record<string, string>>,
): CsvOptions {
  const known = csv.columns ?? csv.types ?? {};
  const others = new Map(
    Object.entries(types).map((entry) => [foldCase(entry[0]), entry]),
  );
  const merged = Object.fromEntries([
    // In their places, as `columns` go by the order.
    ...Object.entries(known).map(([name, type]) => {
      const other = others.get(foldCase(name));
      others.delete(foldCase(name));
      return [name, other ? other[1] : type];
    }),
    ...others.values(),
  ]);
  return { ...csv, [csv.columns ? 'columns' : 'types']: merged };
}

/** The type that the app gives a column, if it does. */
export function typeAskedFor(
  csv: CsvOptions | undefined,
  column: string,
): string | undefined {
  if (csv?.all_varchar) return 'VARCHAR';
  const types = Object.entries(csv?.columns ?? csv?.types ?? {});
  return types.find(([name]) => foldCase(name) === foldCase(column))?.[1];
}

/**
 * A file as DuckDB can read it: one in an encoding that only the browser knows becomes UTF-8. That
 * takes the memory of the file, of its text and of the new file at once, so it is only for one that
 * is in memory anyway.
 */
export function decodeCsv(
  file: DuckDBTableFile,
  csv: CsvOptions | undefined,
): { file: DuckDBTableFile; csv: CsvOptions | undefined } {
  if (!csv?.encoding || !isCsv(file.format) || isDuckDBEncoding(csv.encoding))
    return { file, csv };
  const { encoding, ...rest } = csv;
  if (csv.compression && csv.compression !== 'none')
    throw new TypeError(
      `a compressed file cannot be in the encoding "${encoding}".`,
    );
  let decoder: TextDecoder;
  try {
    decoder = new TextDecoder(encoding);
  } catch {
    throw new TypeError(`there is no encoding "${encoding}".`);
  }
  const data = new TextEncoder().encode(decoder.decode(file.data));
  return { file: { ...file, data }, csv: rest };
}

/**
 * Runs `read` with the options for a CSV file, and gives the rows that DuckDB left out, if the app
 * wants to know them. Their tables have names of their own, as other queries may run in between,
 * and are gone afterwards.
 */
export async function readTelling<T>(
  { csv, onRejectedRows }: CsvLoadOptions,
  query: TableTarget['query'],
  read: (csv: CsvOptions | undefined) => Promise<T>,
): Promise<{ result: T; rejected?: RejectedRows | undefined }> {
  if (!csv?.ignore_errors || !onRejectedRows)
    return { result: await read(csv) };
  // DuckDB takes no name here that needs quotes.
  const table = `ngx_duckkit_rejects_${Math.random().toString(36).slice(2)}`;
  const scan = `${table}_scan`;
  let shouldDrop = true;
  try {
    const result = await read({
      ...csv,
      rejects_table: table,
      rejects_scan: scan,
    });
    // DuckDB makes them with the first table that it reads the file for. One that fails makes none.
    const { found } = onlyRow(
      await query(
        `SELECT count(*) AS found FROM duckdb_tables() WHERE table_name = '${table}'`,
      ),
    );
    if (found === 0) {
      shouldDrop = false;
      return { result };
    }
    return { result, rejected: await rejectedRows(table, query) };
  } finally {
    if (shouldDrop) {
      await query(
        `DROP TABLE IF EXISTS temp.main.${table}; DROP TABLE IF EXISTS temp.main.${scan}`,
      ).catch(() => undefined);
    }
  }
}

async function rejectedRows(
  table: string,
  query: TableTarget['query'],
): Promise<RejectedRows> {
  // A row can have several errors. The first is why DuckDB stopped at it.
  const rows = tableToRows(
    await query(`
      SELECT line::DOUBLE AS line, min_by(error_message, rowid) AS reason,
        min_by(coalesce(column_name, ''), rowid) AS "column",
        min_by(coalesce(csv_line, ''), rowid) AS text,
        (count(*) OVER ())::DOUBLE AS count
      FROM temp.main.${table} GROUP BY line ORDER BY line LIMIT ${TOLD_ROWS}`),
  ) as unknown as (RejectedRow & { count: number })[];
  return {
    count: rows[0]?.count ?? 0,
    first: rows.map(({ line, reason, column, text }) => ({
      line,
      reason,
      ...(column && { column }),
      text,
    })),
  };
}

/** Tells the app of the rows that were left out. The table is there, so an error is not its own. */
export function tellRejectedRows(
  { onRejectedRows }: CsvLoadOptions,
  rejected: RejectedRows | undefined,
  injector: Injector,
  signals: AbortSignals,
): void {
  if (!rejected || !onRejectedRows) return;
  // The injector may be gone.
  if (signals.some((signal) => signal?.aborted)) return;
  injector.get(NgZone).run(() => {
    try {
      runInInjectionContext(injector, () => onRejectedRows(rejected));
    } catch (error) {
      injector.get(ErrorHandler).handleError(error);
    }
  });
}
