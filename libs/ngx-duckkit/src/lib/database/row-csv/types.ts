/** What a JavaScript value is for DuckDB. */
export type ValueKind =
  | 'whole'
  | 'bigint'
  | 'huge'
  | 'double'
  | 'text'
  | 'boolean'
  | 'date'
  | 'list'
  | 'struct';

/** What the values in one place are: in a column, in a field of its objects, or in its lists. */
export interface ValueShape {
  /** The column that it is in. */
  readonly column: string;
  /** The column and the fields on the way, such as `customer.address`. */
  readonly path: string;
  readonly depth: number;
  /** The type that the app gives the column. */
  type?: string | undefined;
  /** `undefined` while every value was `null`. */
  kind?: ValueKind | undefined;
  /** Of what is in the lists. */
  item?: ValueShape | undefined;
  /** Of the objects, by name. */
  fields?: Map<string, ValueShape> | undefined;
}

/** Rows as DuckDB can read them. */
export interface RowCsv {
  readonly data: Uint8Array;
  /** What reads them, for `FROM`, once DuckDB has `data` as the file `path`. */
  reader(path: string): string;
}
