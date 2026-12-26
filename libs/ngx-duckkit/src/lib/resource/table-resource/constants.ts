/**
 * `DuckDBDataProtocol.BROWSER_FILEREADER`, without importing DuckDB-WASM into the app's first
 * bundle.
 */
export const BROWSER_FILEREADER = 2;

/** What DuckDB says of a value in a CSV file that does not fit its column: the column, and why. */
export const WRONG_VALUE =
  /Error when converting column "(.*?)"\. (.*?)(?=\n\nColumn |$)/s;

/** How much of DuckDB's message is shown for rows of the app, in characters. */
export const MAX_REASON = 500;
