import { DuckkitError } from '../errors/errors';
import { SqlQuery } from '../sql/types';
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
    this.query = options?.query;
  }
}
