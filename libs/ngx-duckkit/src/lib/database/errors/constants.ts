/**
 * The spaces that DuckDB takes as plain ones, one character each, and the longer parts in which
 * it leaves them alone: strings, quoted names and line comments.
 */
export const HARD_SPACES =
  /'[^']*'|"[^"]*"|\$(\w*)\$[\s\S]*?\$\1\$|--[^\n]*|[\u00a0\u2000-\u200b\u202f\u205f\u2060\u3000\ufeff]/g;

/**
 * What browsers say when DuckDB-WASM cannot download a file, where that is hard to tell, and what
 * it means. Without its extension a query fails inside WebAssembly, and works once that downloads.
 */
export const HINTS: readonly (readonly [message: RegExp, hint: string])[] = [
  [
    /table index is out of bounds|^index out of bounds$|call_indirect|signature mismatch/i,
    'DuckDB fails like this once one of its extensions did not download, such as the one for Parquet, JSON or time zones. The query works once that does, without a reload. To serve the extensions yourself, see `extensions` in provideDuckDB().',
  ],
  [
    /^\s*A network error occurred\.?\s*$/i,
    'DuckDB could not download a file: one that it reads, or its extension for Parquet, JSON or time zones.',
  ],
];

/** Marks `DuckDBStartError` across copies of the library so {@link isDuckDBStartError} works without `instanceof`. */
export const DUCKDB_START_ERROR = Symbol.for('ngx-duckkit.duckdb-start-error');

/** Marks `SqlQueryError` across copies of the library so {@link isSqlQueryError} works without `instanceof`. */
export const SQL_QUERY_ERROR = Symbol.for('ngx-duckkit.sql-query-error');
