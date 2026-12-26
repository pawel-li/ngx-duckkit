import { DUCKKIT_ERROR, DUCKKIT_ERROR_CODE } from './constants';
import { DuckkitErrorCode } from './types';

/**
 * Marks an error class prototype on first construction so the symbol stays off instances
 * while keeping the class tree-shakeable (unlike a `static {}` block).
 */
export function markErrorPrototype(prototype: object, mark: symbol): void {
  if (!(mark in prototype)) {
    Object.defineProperty(prototype, mark, { value: true });
  }
}

/**
 * The base of every error ngx-duckkit throws. Its `code` says what went wrong; the subclasses
 * add what is needed to handle it, such as the query and DuckDB's position for a
 * `SqlQueryError`. Messages are for people and may change: check `code` or the class instead.
 *
 * It is thrown as it is only for `no-provider`, `destroyed`, `worker-failed`, `tab-closed`,
 * `query-timeout`, `unknown-table`, `refresh-failed` and `row-changed`.
 */
export class DuckkitError<
  C extends DuckkitErrorCode = DuckkitErrorCode,
> extends Error {
  override readonly name: string = 'DuckkitError';

  constructor(
    /** What went wrong: see {@link DuckkitErrorCode}. */
    readonly code: C,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    // On the prototype, so it is not an own property that shows in logs and comparisons.
    markErrorPrototype(DuckkitError.prototype, DUCKKIT_ERROR);
  }
}

/**
 * Whether a value is an error from ngx-duckkit, such as `sqlResource().error()`. Unlike
 * `instanceof DuckkitError`, it is also true for errors from another copy of the library, as
 * another package may bring.
 *
 * @example
 * ```ts
 * const error = orders.error();
 * if (error instanceof SqlQueryError) highlight(error.position);
 * else if (isDuckkitError(error) && error.code === DUCKKIT_ERROR_CODE.START_FAILED) showOfflineNotice();
 * ```
 */
export function isDuckkitError(value: unknown): value is DuckkitError {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as { [DUCKKIT_ERROR]?: unknown })[DUCKKIT_ERROR] === true
  );
}

/** The message of a thrown value, which need not be an `Error`: Angular's `HttpErrorResponse` is not. */
export function messageOf(thrown: unknown): string {
  const message = (thrown as { message?: unknown } | null | undefined)?.message;
  return typeof message === 'string' ? message : String(thrown);
}

/**
 * Whether something failed because the tab that ran a shared database has closed. The next one
 * that needs DuckDB runs it, so it may work there.
 */
export function isTabClosed(thrown: unknown): boolean {
  return (
    isDuckkitError(thrown) &&
    (thrown.code === DUCKKIT_ERROR_CODE.TAB_CLOSED || isTabClosed(thrown.cause))
  );
}
