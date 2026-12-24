import { SqlRow } from '../rows/types';
import { SqlQuery } from '../sql/types';
import { SqlRowValidationError } from './errors';
import {
  SqlRowParser,
  SqlRowSchema,
  StandardSchemaV1,
  StandardSchemaV1Result,
} from './types';

/**
 * Checks or maps every row of a result with a {@link SqlRowParser}. `DuckDB.query()` and
 * `sqlResource()` do it when they get one as their second argument, so this is for rows from
 * elsewhere, such as a connection of your own.
 *
 * A Standard Schema is used through `~standard.validate`. When the schema has async checks the
 * result is a promise, and the first row that fails, by position, throws a
 * {@link SqlRowValidationError}. A schema without Standard Schema support has its `parse`
 * method called, and a function is called with each row; whatever they throw is passed on.
 *
 * The error names the `query` that gave the rows, if you pass it.
 *
 * @example
 * ```ts
 * const table = await connection.query('SELECT * FROM orders');
 * const orders = await parseRows(tableToRows(table), OrderSchema);
 * ```
 */
export function parseRows<T>(
  rows: readonly SqlRow[],
  parser: SqlRowParser<T>,
  query?: SqlQuery,
): T[] | Promise<T[]> {
  if (isStandardSchema<T>(parser)) return validateRows(rows, parser, query);
  if (typeof parser === 'function') return rows.map((row) => parser(row));
  return rows.map((row) => parser.parse(row));
}

/**
 * Whether a value is a Standard Schema. Checked before anything else, because some schemas are
 * functions too: an ArkType schema returns its errors when called, rather than throwing.
 */
export function isStandardSchema<T = unknown>(
  value: unknown,
): value is StandardSchemaV1<unknown, T> {
  const schema = value as Partial<StandardSchemaV1> | null | undefined;
  return typeof schema?.['~standard']?.validate === 'function';
}

/**
 * Whether an argument is a row parser rather than options: a function, a Standard Schema, or an
 * object with a `parse` method, which options never have.
 */
export function isParser<T>(value: unknown): value is SqlRowParser<T> {
  return (
    typeof value === 'function' ||
    isStandardSchema(value) ||
    typeof (value as Partial<SqlRowSchema<T>> | undefined)?.parse === 'function'
  );
}

function validateRows<T>(
  rows: readonly SqlRow[],
  schema: StandardSchemaV1<unknown, T>,
  query: SqlQuery | undefined,
): T[] | Promise<T[]> {
  const standard = schema['~standard'];
  const values: T[] = [];
  for (let i = 0; i < rows.length; i++) {
    const result = standard.validate(rows[i]);
    if (isPromiseLike(result)) {
      // Async checks: start the rest too, and wait for them all.
      const pending = [
        result,
        ...rows.slice(i + 1).map((row) => standard.validate(row)),
      ];
      return Promise.all(pending).then((settled) => [
        ...values,
        ...settled.map((r, j) => valueOf(r, i + j, query)),
      ]);
    }
    // Synchronous checks stop at the first row that fails.
    values.push(valueOf(result, i, query));
  }
  return values;
}

function valueOf<T>(
  result: StandardSchemaV1Result<T>,
  index: number,
  query: SqlQuery | undefined,
): T {
  if (result.issues)
    throw new SqlRowValidationError(result.issues, index, query);
  return result.value;
}

function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
  return typeof (value as { then?: unknown }).then === 'function';
}
