import type { AsyncDuckDB } from '@duckdb/duckdb-wasm';

/**
 * For each database `instantiateDuckDB()` started, a signal that aborts when its worker fails,
 * with the error as its reason. DuckDB-WASM itself only logs such a failure, and never settles
 * the calls that were waiting for the worker.
 */
export const WORKER_FAILURES = new WeakMap<AsyncDuckDB, AbortSignal>();

/*
 * How long the worker may say nothing about the `.wasm` file, in seconds, before the page…
 */

/** …asks the server whether it has the file. */
export const ASK_AFTER = 5;
/**
 * …loads the file itself, or gives up a download that is known to have stopped. A phone may be
 * without a network for some seconds, and an old one needs some to compile the file.
 */
export const TRY_AFTER = 30;
/** …gives up, though it has not found out why, as when the server answers neither of them. */
export const GIVE_UP_AFTER = 300;
