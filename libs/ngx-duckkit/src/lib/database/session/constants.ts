/** How long an error of a query waits for DuckDB to say that it still works, in milliseconds. */
export const ANSWER_LIMIT = 5000;

/** The errors after which DuckDB was asked, as one can come by twice. */
export const ASKED = new WeakSet<object>();
