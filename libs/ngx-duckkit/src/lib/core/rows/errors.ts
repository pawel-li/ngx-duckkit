import { DuckkitError, markErrorPrototype } from '../errors/errors';
import { SqlQuery } from '../sql/types';
import { SQL_RESULT_ERROR } from './constants';
import { SqlResultErrorCode } from './types';

/**
 * Thrown when DuckDB ran a query but its result cannot be used: two columns have the same name
 * (`duplicate-columns`), a column holds values that cannot be read (`unsupported-type`), or there
 * are several columns where `sqlResource.scalar()` takes one (`too-many-columns`). The query needs changing, as the message says.
 */
export class SqlResultError extends DuckkitError<SqlResultErrorCode> {
  override readonly name = 'SqlResultError';
  /** The query whose result it was, when `DuckDB.query()` ran it rather than `tableToRows()`. */
  readonly query: SqlQuery | undefined;

  constructor(
    code: SqlResultErrorCode,
    /** The names of the columns at fault. */
    readonly columns: readonly string[],
    message: string,
    options?: ErrorOptions & { readonly query?: SqlQuery | undefined },
  ) {
    super(code, message, options);
    markErrorPrototype(SqlResultError.prototype, SQL_RESULT_ERROR);
    this.query = options?.query;
  }
}

/**
 * Whether a value is a {@link SqlResultError}, including errors from another copy of the library
 * where `instanceof` fails.
 */
export function isSqlResultError(value: unknown): value is SqlResultError {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as { [SQL_RESULT_ERROR]?: unknown })[SQL_RESULT_ERROR] === true
  );
}
