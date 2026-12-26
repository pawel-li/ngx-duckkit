import { DUCKKIT_ERROR_CODE } from '../errors/constants';
import { DuckkitError } from '../errors/errors';
import { SqlRow } from '../rows/types';
import { SqlQuery } from '../sql/types';
import { SqlRowValidationError } from './errors';
import {
  SqlRowParser,
  SqlRowParserOptions,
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
 * The error names the `query` that gave the rows, if you pass it. With `validate: 'first'`, only the
 * first row is checked, and it must come back unchanged.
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
  { validate }: SqlRowParserOptions = {},
): T[] | Promise<T[]> {
  if (validate === 'first') return parseFirst(rows, parser, query);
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

/** Checks the first row, and passes all of them on. */
function parseFirst<T>(
  rows: readonly SqlRow[],
  parser: SqlRowParser<T>,
  query: SqlQuery | undefined,
): T[] | Promise<T[]> {
  const [firstRow] = rows;
  if (!firstRow) return [];
  // The parser gets a copy, as a function may change the row that it gets.
  const parsed = parseRows([copyOf(firstRow) as SqlRow], parser, query);
  const passOn = ([first]: T[]) => {
    assertUnchanged(firstRow, first);
    return rows.slice() as T[];
  };
  return isPromiseLike(parsed) ? parsed.then(passOn) : passOn(parsed);
}

/** Throws when the parser made something else of a row. */
function assertUnchanged(row: SqlRow, parsed: unknown): void {
  if (sameValue(row, parsed)) return;
  const other = parsed as SqlRow;
  const names = sameKind(row, parsed)
    ? [...new Set([...Object.keys(row), ...Object.keys(other)])]
        .filter(
          (name) =>
            !Object.hasOwn(row, name) ||
            !Object.hasOwn(other, name) ||
            !sameValue(row[name], other[name]),
        )
        .map((name) => `"${name}"`)
        .join(', ')
    : '';
  throw new DuckkitError(
    DUCKKIT_ERROR_CODE.ROW_CHANGED,
    `[ngx-duckkit] With validate: 'first', the schema or function checks only the first row, and the others are passed on as they are. But it ${names ? `changed, added or left out ${names}` : 'returned something else than the row'}, so the first row would differ from the others. Use validate: 'all', or have it return the row unchanged.`,
  );
}

/** A copy of a value in a row, with all that can be changed in it but the bytes of a `BLOB`. */
function copyOf(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(copyOf);
  if (value instanceof Date) return new Date(value.getTime());
  if (!isPlainObject(value)) return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [key, copyOf(item)]),
  );
}

function isPlainObject(value: unknown): value is object {
  return (
    typeof value === 'object' &&
    value !== null &&
    Object.getPrototypeOf(value) === Object.prototype
  );
}

/** Whether two values have the same content. An object of a class is not the same as a plain one. */
function sameValue(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (!sameKind(a, b)) return false;
  if (a instanceof Date) return Object.is(a.getTime(), (b as Date).getTime());
  if (a instanceof Uint8Array)
    return (
      a.length === (b as Uint8Array).length &&
      a.every((byte, i) => byte === (b as Uint8Array)[i])
    );
  if (Array.isArray(a)) {
    const other = b as unknown[];
    if (a.length !== other.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (i in a !== i in other || !sameValue(a[i], other[i])) return false;
    }
    return true;
  }
  if (!isPlainObject(a)) return false;
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b as object).length &&
    keys.every(
      (key) =>
        Object.hasOwn(b as object, key) &&
        sameValue((a as SqlRow)[key], (b as SqlRow)[key]),
    )
  );
}

/** Whether both are objects, of the same class. */
function sameKind(a: unknown, b: unknown): boolean {
  return (
    typeof a === 'object' &&
    typeof b === 'object' &&
    a !== null &&
    b !== null &&
    Object.getPrototypeOf(a) === Object.getPrototypeOf(b)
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

function isPromiseLike<T>(value: unknown): value is Promise<T> {
  return typeof (value as { then?: unknown }).then === 'function';
}
