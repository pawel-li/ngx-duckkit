import { tableToRows } from '../../core/rows/rows';
import { sqlIdentifier } from '../../core/sql/sql';
import { TableTarget } from '../tables/types';
import { TableColumn, TableSchema } from './types';

/** The quoted name of a table, with its schema when that need not be the current one. */
export function tableName(name: string, schema?: TableSchema): string {
  return (schema ? sqlIdentifier(...schema, name) : sqlIdentifier(name)).text;
}

/** Where a connection creates tables now, which a `USE` changes. */
export async function currentSchema({
  query,
}: TableTarget): Promise<TableSchema> {
  const [row] = tableToRows(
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
