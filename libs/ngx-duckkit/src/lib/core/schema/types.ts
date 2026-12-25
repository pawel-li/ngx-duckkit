import { SqlRow } from '../rows/types';

/**
 * A schema that implements Standard Schema v1 (https://standardschema.dev), as Zod (3.24 and
 * later), Valibot, ArkType and others do. The interface is copied from the spec, as it
 * suggests, so the library depends on none of those libraries.
 */
export interface StandardSchemaV1<Input = unknown, Output = Input> {
  readonly '~standard': StandardSchemaV1Props<Input, Output>;
}

/** The `~standard` property of a {@link StandardSchemaV1} schema. */
export interface StandardSchemaV1Props<Input = unknown, Output = Input> {
  readonly version: 1;
  readonly vendor: string;
  /** Checks a value; the result may be a promise when the schema has async checks. */
  readonly validate: (
    value: unknown,
  ) => StandardSchemaV1Result<Output> | Promise<StandardSchemaV1Result<Output>>;
  readonly types?:
    | { readonly input: Input; readonly output: Output }
    | undefined;
}

/** What a Standard Schema's `validate` returns: the value, or the issues found. */
export type StandardSchemaV1Result<Output> =
  | { readonly value: Output; readonly issues?: undefined }
  | { readonly issues: readonly StandardSchemaV1Issue[] };

/** One problem a Standard Schema found, such as a missing or mistyped column. */
export interface StandardSchemaV1Issue {
  readonly message: string;
  /** Where the problem is, such as `['region']`; segments may also be `{ key }` objects. */
  readonly path?:
    | readonly (PropertyKey | { readonly key: PropertyKey })[]
    | undefined;
}

/**
 * Anything with a `parse(row)` method that returns the row or throws, such as a schema from a
 * library without Standard Schema support. The row type is what `parse` returns.
 */
export interface SqlRowSchema<T> {
  parse(row: SqlRow): T;
}

/**
 * Checks or maps each row of a result:
 *
 * - a Standard Schema, such as a Zod, Valibot or ArkType schema;
 * - an object with a `parse(row)` method;
 * - a function that takes a row and returns the value to keep.
 *
 * The row type is the schema's output, or what the function returns.
 */
export type SqlRowParser<T> =
  | StandardSchemaV1<unknown, T>
  | SqlRowSchema<T>
  | ((row: SqlRow) => T);

/** What comes with a {@link SqlRowParser} in `sqlResource()`, `DuckDB.query()` and `parseRows()`. */
export interface SqlRowParserOptions {
  /**
   * Which rows the parser gets. Defaults to `'all'`.
   *
   * With `'first'` it checks only the first row, and the others are passed on as they are, unchecked.
   * That saves time on a large result, and still finds a column that is missing or has another type.
   *
   * As the others are passed on, the parser must not change a row. When it changes the first one, as
   * `z.coerce.date()`, a default or a key that the schema does not have do, you get a `DuckkitError`
   * with the code `row-changed`. It cannot see a change that this row does not need, such as that of a
   * date that is `NULL` there.
   */
  readonly validate?: 'all' | 'first' | undefined;
}
