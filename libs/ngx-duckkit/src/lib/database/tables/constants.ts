/**
 * For how long the start of a file is looked at before DuckDB downloads it, in milliseconds. The
 * table of a slower server waits no longer than this, and is created without the look.
 */
export const LOOK_LIMIT = 3000;
