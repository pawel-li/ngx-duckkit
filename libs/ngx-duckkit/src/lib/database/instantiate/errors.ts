import { DUCKKIT_ERROR_CODE } from '../../core/errors/constants';
import { DuckkitError, messageOf } from '../../core/errors/errors';
import { DuckDBStartErrorCode } from './types';

/**
 * Thrown when DuckDB does not start: on the server or in Node (`not-in-browser`), for a bundle
 * without a worker script (`bad-bundle`), when `opfs()` cannot open its file
 * (`storage-unsupported`, `storage-in-use`), or when the worker, the `.wasm` download, opening the
 * database, one of `tables` or `init` failed (`start-failed`), whose `cause` is the original
 * error and whose message is its message, after the name of the table if one failed.
 */
export class DuckDBStartError extends DuckkitError<DuckDBStartErrorCode> {
  override readonly name = 'DuckDBStartError';
}

/** `thrown` as a {@link DuckDBStartError}: as it is if it is one, otherwise as the cause of a `start-failed`. */
export function toStartError(thrown: unknown): DuckDBStartError {
  return thrown instanceof DuckDBStartError
    ? thrown
    : new DuckDBStartError(DUCKKIT_ERROR_CODE.START_FAILED, messageOf(thrown), {
        cause: thrown,
      });
}
