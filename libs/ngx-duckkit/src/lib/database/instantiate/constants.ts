import type { AsyncDuckDB } from '@duckdb/duckdb-wasm';

/**
 * For each database `instantiateDuckDB()` started, what aborts when its worker fails, with the
 * error as its reason. DuckDB-WASM itself only logs such a failure, and never settles the calls
 * that were waiting for the worker. Who finds out that DuckDB is broken aborts it too, which ends
 * the worker, in whichever tab that runs.
 */
export const WORKER_FAILURES = new WeakMap<AsyncDuckDB, AbortController>();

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

/** What DuckDB answers at once, as long as it works and nothing else runs in its worker. */
export const SIGN_OF_LIFE = 'SELECT 1';

/**
 * How long a worker that has nothing else to do may leave a question without an answer, in
 * seconds. Rather too long, as DuckDB starts again after it, without the tables in memory.
 */
export const SILENCE_LIMIT = 30;
