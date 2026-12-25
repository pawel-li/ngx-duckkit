/** `DuckDBAccessMode.READ_WRITE`, without importing DuckDB-WASM into the app's first bundle. */
export const READ_WRITE = 3;

/** How Chromium, Firefox and Safari say that a file is open somewhere else. */
export const IN_USE =
  /NoModificationAllowedError|InvalidStateError|createSyncAccessHandle|No modification allowed|object is in an invalid state/;

/** What Safari throws when several databases start at once, and says is `transient`. */
export const TRANSIENT = /UnknownError|unknown transient reason/;

/** How long to wait before each new try to open a file, in milliseconds. */
export const RETRY_DELAYS = [50, 150, 300, 500];

/** The same when tabs share it: the one that had it open is gone, but its worker may end later. */
export const SHARED_RETRY_DELAYS = [...RETRY_DELAYS, 1000, 2000, 3000];
