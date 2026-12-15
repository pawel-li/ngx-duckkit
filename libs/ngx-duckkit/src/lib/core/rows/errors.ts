import { DuckkitError } from '../errors/errors';
import { SqlQuery } from '../sql/types';
import { SqlResultErrorCode } from './types';

/**
 * Thrown when DuckDB ran a query but its result cannot be turned into rows: two columns have
 * the same name (`duplicate-columns`), or a column holds values that cannot be read
 * (`unsupported-type`). The query needs changing, as the message says.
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
    options?: ErrorOptions & { readonly query?: SqlQuery },
  ) {
    super(code, message, options);
    this.query = options?.query;
  }
}
