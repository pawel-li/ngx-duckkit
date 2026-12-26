import { tableToRows } from '../../core/rows/rows';
import { sqlIdentifier } from '../../core/sql/sql';
import { ArrowTable, SqlRow } from '../../core/rows/types';
import { TableColumn, TableSchema, TableTarget } from './types';

/** The quoted name of a table, with its schema when that need not be the current one. */
export function tableName(name: string, schema?: TableSchema): string {
  return (schema ? sqlIdentifier(...schema, name) : sqlIdentifier(name)).text;
}

/** The row of a query that always has one, as `count(*)` without a `GROUP BY` does. */
export function onlyRow(table: ArrowTable): SqlRow {
  const [row] = tableToRows(table);
  if (!row) throw new Error('DuckDB gave no row.');
  return row;
}

/** Where a connection creates tables now, which a `USE` changes. */
export async function currentSchema({
  query,
}: TableTarget): Promise<TableSchema> {
  const row = onlyRow(
    await query(
      'SELECT current_database() AS database, current_schema() AS schema',
    ),
  );
  return [String(row['database']), String(row['schema'])];
}

/** The columns of a table by its quoted name, or of a query that starts with `FROM`. */
export async function columnsOf(
  tableOrQuery: string,
  { query }: TableTarget,
): Promise<TableColumn[]> {
  return tableToRows(await query(`DESCRIBE ${tableOrQuery}`)).map((row) => ({
    name: String(row['column_name']),
    type: String(row['column_type']),
  }));
}

export function findColumn(
  columns: readonly TableColumn[],
  name: string,
): TableColumn | undefined {
  return columns.find((column) => foldCase(column.name) === foldCase(name));
}

/** A name as DuckDB compares it: only A to Z are the same in both cases, so `Ż` and `ż` differ. */
export function foldCase(name: string): string {
  return name.replace(/[A-Z]/g, (letter) => letter.toLowerCase());
}

/**
 * Canonical key for change tracking of an unqualified or schema/catalog-qualified table.
 * Unqualified `'orders'` and `['main', 'orders']` map to the same key; other schemas stay distinct.
 */
export function tableKey(
  table: string | readonly [string, ...string[]],
): string {
  const raw: readonly [string, ...string[]] =
    typeof table === 'string' ? [table] : table;
  const parts: readonly [string, ...string[]] =
    raw.length === 2 && raw[1] !== undefined && foldCase(raw[0]) === 'main'
      ? [raw[1]]
      : raw;
  if (parts.length === 1) {
    const folded = foldCase(parts[0]);
    return folded.startsWith('"') ? sqlIdentifier(folded).text : folded;
  }
  return sqlIdentifier(...(parts.map(foldCase) as [string, ...string[]])).text;
}
