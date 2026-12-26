import { DUCKKIT_ERROR_CODE } from '../../core/errors/constants';
import type { DuckkitError } from '../../core/errors/errors';
import type { DuckkitErrorCode } from '../../core/errors/types';
import type { SqlResultError } from '../../core/rows/errors';
import type { SqlResultErrorCode } from '../../core/rows/types';
import type { SqlRowValidationError } from '../../core/schema/errors';
import type { DuckDBStartError, SqlQueryError } from './errors';

/** The codes of a `DuckDBStartError`. */
export type DuckDBStartErrorCode =
  | typeof DUCKKIT_ERROR_CODE.NOT_IN_BROWSER
  | typeof DUCKKIT_ERROR_CODE.BAD_BUNDLE
  | typeof DUCKKIT_ERROR_CODE.START_FAILED
  | typeof DUCKKIT_ERROR_CODE.STORAGE_UNSUPPORTED
  | typeof DUCKKIT_ERROR_CODE.STORAGE_IN_USE;

/** Codes thrown as a plain {@link DuckkitError} rather than one of the subclasses. */
export type PlainDuckkitErrorCode = Exclude<
  DuckkitErrorCode,
  | typeof DUCKKIT_ERROR_CODE.QUERY_FAILED
  | typeof DUCKKIT_ERROR_CODE.ROW_INVALID
  | SqlResultErrorCode
  | DuckDBStartErrorCode
>;

/** Discriminated union of every error ngx-duckkit throws, narrowed by `error.code`. */
export type AnyDuckkitError =
  | SqlQueryError
  | SqlResultError
  | SqlRowValidationError
  | DuckDBStartError
  | DuckkitError<PlainDuckkitErrorCode>;

/** What `SqlQueryError` reads from DuckDB's error message. */
export interface DuckDBErrorReport {
  readonly message: string;
  readonly kind?: string | undefined;
  readonly subtype?: string | undefined;
  readonly position?: number | undefined;
  readonly identifier?: string | undefined;
  readonly candidates: readonly string[];
}
