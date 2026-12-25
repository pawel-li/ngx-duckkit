import { DUCKKIT_ERROR_CODE } from '../../core/errors/constants';

/** The codes of a `DuckDBStartError`. */
export type DuckDBStartErrorCode =
  | typeof DUCKKIT_ERROR_CODE.NOT_IN_BROWSER
  | typeof DUCKKIT_ERROR_CODE.BAD_BUNDLE
  | typeof DUCKKIT_ERROR_CODE.START_FAILED
  | typeof DUCKKIT_ERROR_CODE.STORAGE_UNSUPPORTED
  | typeof DUCKKIT_ERROR_CODE.STORAGE_IN_USE;

/** What `SqlQueryError` reads from DuckDB's error message. */
export interface DuckDBErrorReport {
  readonly message: string;
  readonly kind?: string | undefined;
  readonly subtype?: string | undefined;
  readonly position?: number | undefined;
  readonly identifier?: string | undefined;
  readonly candidates: readonly string[];
}
