/** The names of a database and a schema in it. */
export type TableSchema = readonly [database: string, schema: string];

/** A column of a table or a file, with the name of its DuckDB type. */
export interface TableColumn {
  readonly name: string;
  readonly type: string;
}
