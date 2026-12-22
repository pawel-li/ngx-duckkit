import type { AsyncDuckDB } from '@duckdb/duckdb-wasm';

/**
 * For each database `instantiateDuckDB()` started, a signal that aborts when its worker fails,
 * with the error as its reason. DuckDB-WASM itself only logs such a failure, and never settles
 * the calls that were waiting for the worker.
 */
export const WORKER_FAILURES = new WeakMap<AsyncDuckDB, AbortSignal>();
