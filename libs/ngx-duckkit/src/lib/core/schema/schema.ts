import { SqlRow } from '../rows/types';
import {
  SqlRowParser,
  StandardSchemaV1,
  StandardSchemaV1Issue,
  StandardSchemaV1Result,
} from './types';

/**
 * Thrown when a row does not match a Standard Schema. It carries the schema's issues, so
 * helpers that take a failure result, such as Zod's `z.prettifyError()`, accept it.
 */
export class SqlRowValidationError extends Error {
  override readonly name = 'SqlRowValidationError';

  constructor(
    /** What the schema found wrong with the row. */
    readonly issues: readonly StandardSchemaV1Issue[],
    /** The position of the row in the result, counting from 0. */
    readonly index: number,
  ) {
    super(
      `rows[${index}] does not match the schema: ${issues.map(describeIssue).join('; ')}`,
    );
  }
}

/**
 * Checks or maps every row of a result with a {@link SqlRowParser}.
 *
 * A Standard Schema is used through `~standard.validate`. When the schema has async checks the
 * result is a promise, and the first row that fails, by position, throws a
 * {@link SqlRowValidationError}. A schema without Standard Schema support has its `parse`
 * method called, and a function is called with each row; whatever they throw is passed on.
 *
 * @example
 * ```ts
 * const orders = await parseRows(await inject(DuckDB).query(sql`SELECT * FROM orders`), OrderSchema);
 * ```
 */
export function parseRows<T>(
  rows: readonly SqlRow[],
  parser: SqlRowParser<T>,
): T[] | Promise<T[]> {
  if (isStandardSchema<T>(parser)) return validateRows(rows, parser);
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

function validateRows<T>(
  rows: readonly SqlRow[],
  schema: StandardSchemaV1<unknown, T>,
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
        ...settled.map((r, j) => valueOf(r, i + j)),
      ]);
    }
    // Synchronous checks stop at the first row that fails.
    values.push(valueOf(result, i));
  }
  return values;
}

function valueOf<T>(result: StandardSchemaV1Result<T>, index: number): T {
  if (result.issues) throw new SqlRowValidationError(result.issues, index);
  return result.value;
}

function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
  return typeof (value as { then?: unknown }).then === 'function';
}

/** `region: Expected a string`, or only the message when the issue has no path. */
function describeIssue(issue: StandardSchemaV1Issue): string {
  const path = issue.path
    ?.map((segment) =>
      String(typeof segment === 'object' ? segment.key : segment),
    )
    .join('.');
  return path ? `${path}: ${issue.message}` : issue.message;
}
