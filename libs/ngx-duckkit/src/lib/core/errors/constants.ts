/**
 * Marks ngx-duckkit errors. `Symbol.for()` gives the same symbol to every copy of the library,
 * so {@link isDuckkitError} also knows errors from another copy, where `instanceof` fails.
 */
export const DUCKKIT_ERROR = Symbol.for('ngx-duckkit.error');

/**
 * Every `code` of an ngx-duckkit error, by name, each with the error class that has it. The
 * values are plain strings, so `error.code === 'query-failed'` works as well as
 * `error.code === DUCKKIT_ERROR_CODE.QUERY_FAILED`, in templates too. New codes may come in
 * minor versions, so give a `switch (error.code)` a `default` branch.
 */
export const DUCKKIT_ERROR_CODE = {
  /** `DuckDBStartError`: DuckDB-WASM needs Web Workers, which the server (SSR) and Node do not have. */
  NOT_IN_BROWSER: 'not-in-browser',
  /** `DuckDBStartError`: the selected DuckDB bundle has no worker script. */
  BAD_BUNDLE: 'bad-bundle',
  /** `DuckDBStartError`: the worker, the `.wasm` download, opening the database, one of `tables` or `init` failed; `cause` is the original error, if there was one. */
  START_FAILED: 'start-failed',
  /** `DuckDBStartError`: `opfs()` cannot keep data here, for this version of DuckDB-WASM or in this browser. */
  STORAGE_UNSUPPORTED: 'storage-unsupported',
  /** `DuckDBStartError`: the database in `opfs()` is open somewhere else, such as in another tab. */
  STORAGE_IN_USE: 'storage-in-use',
  /** `DuckkitError`: the worker DuckDB runs in failed after it had started, or `DuckDB.restart()` ended it. The next query starts a new one. */
  WORKER_FAILED: 'worker-failed',
  /** `DuckkitError`: the tab that ran a shared `opfs()` database closed before it answered, so a write may be done or not. The next query works again. */
  TAB_CLOSED: 'tab-closed',
  /** `DuckkitError`: `DuckDB.refresh()` got a name that is not in `tables`. */
  UNKNOWN_TABLE: 'unknown-table',
  /** `DuckkitError`: `DuckDB.refresh()` could not load the table again, which stays as it was; `cause` is the original error. */
  REFRESH_FAILED: 'refresh-failed',
  /** `SqlQueryError`: DuckDB rejected the query, such as for a syntax error or a missing table. */
  QUERY_FAILED: 'query-failed',
  /** `DuckkitError`: DuckDB took longer for the query than its `timeout`. It may still be at it, and do a write. */
  QUERY_TIMEOUT: 'query-timeout',
  /** `SqlResultError`: two columns of the result have the same name. */
  DUPLICATE_COLUMNS: 'duplicate-columns',
  /** `SqlResultError`: a column holds values that cannot be read exactly, such as `INTERVAL`. */
  UNSUPPORTED_TYPE: 'unsupported-type',
  /** `SqlResultError`: `sqlResource.scalar()` got a row with more than one column. */
  TOO_MANY_COLUMNS: 'too-many-columns',
  /** `SqlRowValidationError`: a row does not match the schema. */
  ROW_INVALID: 'row-invalid',
  /** `DuckkitError`: with `validate: 'first'`, the schema changed the first row, so the others would differ from it. */
  ROW_CHANGED: 'row-changed',
  /** `DuckkitError`: `DuckDB` was injected where no `provideDuckDB()` is in scope. */
  NO_PROVIDER: 'no-provider',
  /** `DuckkitError`: `DuckDB` was used after its injector was destroyed. */
  DESTROYED: 'destroyed',
} as const;
