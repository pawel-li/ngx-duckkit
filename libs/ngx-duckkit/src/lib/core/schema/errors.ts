import { DUCKKIT_ERROR_CODE } from '../errors/constants';
import { DuckkitError, markErrorPrototype } from '../errors/errors';
import { SqlQuery } from '../sql/types';
import { SQL_ROW_VALIDATION_ERROR } from './constants';
import { StandardSchemaV1Issue } from './types';

/**
 * Thrown when a row does not match a Standard Schema, with the code `row-invalid`. It carries
 * the schema's issues, so helpers that take a failure result, such as Zod's
 * `z.prettifyError()`, accept it.
 */
export class SqlRowValidationError extends DuckkitError<
  typeof DUCKKIT_ERROR_CODE.ROW_INVALID
> {
  override readonly name = 'SqlRowValidationError';

  constructor(
    /** What the schema found wrong with the row. */
    readonly issues: readonly StandardSchemaV1Issue[],
    /** The position of the row in the result, counting from 0. */
    readonly index: number,
    /** The query that gave the row, unless the rows went to `parseRows()` without it. */
    readonly query?: SqlQuery,
  ) {
    super(
      DUCKKIT_ERROR_CODE.ROW_INVALID,
      `rows[${index}] does not match the schema: ${issues.map(describeIssue).join('; ')}`,
    );
    markErrorPrototype(
      SqlRowValidationError.prototype,
      SQL_ROW_VALIDATION_ERROR,
    );
  }
}

/**
 * Whether a value is a {@link SqlRowValidationError}, including errors from another copy of the
 * library where `instanceof` fails.
 */
export function isSqlRowValidationError(
  value: unknown,
): value is SqlRowValidationError {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as { [SQL_ROW_VALIDATION_ERROR]?: unknown })[
      SQL_ROW_VALIDATION_ERROR
    ] === true
  );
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
