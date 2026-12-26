/** Starts the names of locks and channels, which all of an origin's pages share. */
export const NAME_PREFIX = 'ngx-duckkit:';

/** Changes when tabs with two versions of this library would not understand each other. */
export const PROTOCOL = 1;

/** How often a tab that waits for the host asks whether it is still there, in milliseconds. */
export const HELLO_INTERVAL = 4000;

/** How many of these questions may go without an answer. */
export const MAX_SILENCE = 3;

/** Says that DuckDB is broken: a guest that found out to the host, and the host to its guests. */
export const FAILED = 'failed';

/** What a guest must not ask of the worker, which is another tab's too. */
export const HOST_ONLY: ReadonlySet<string> = new Set([
  'INSTANTIATE',
  'OPEN',
  'RESET',
]);
