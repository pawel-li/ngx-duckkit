export type SchemaNodeKind =
  | 'database'
  | 'schema'
  | 'table'
  | 'view'
  | 'column';

/** A database, schema, table, view or column. */
export interface SchemaNode {
  /** Unique in the tree, and the same after a reload. */
  readonly id: string;
  readonly kind: SchemaNodeKind;
  readonly name: string;
  /** Its name with those of its parents, from the database down: spread it into `sqlIdentifier()`. */
  readonly path: readonly [string, ...string[]];
  readonly children: readonly SchemaNode[];
  /** For a column: its DuckDB type, such as `DECIMAL(10,2)`. */
  readonly dataType?: string | undefined;
  /** For a column: whether it can hold `NULL`. */
  readonly nullable?: boolean | undefined;
  /** For a table: about how many rows it has, as DuckDB estimates it. */
  readonly rowCount?: number | undefined;
}

/** One column of a table or view, as `databaseSchema()` reads it from DuckDB. */
export interface SchemaRow {
  readonly database: string;
  /** The database that names without one refer to. */
  readonly current_database?: string | undefined;
  readonly schema: string;
  readonly table: string;
  readonly kind: 'table' | 'view';
  readonly row_count: number | null;
  readonly column: string | null;
  readonly data_type: string | null;
  readonly nullable: boolean | null;
}

/** Table and column names, in the shape SQL editors take for completion. */
export interface SchemaCompletion {
  readonly [name: string]: readonly string[] | SchemaCompletion;
}
