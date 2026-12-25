/**
 * How DuckDB reads a CSV file. The names are those of DuckDB's own `read_csv()`, and it guesses
 * what you leave out. The values are only ever text, numbers and names in the SQL.
 */
export interface CsvOptions {
  /** What separates the values, such as `';'`. */
  readonly delim?: string | undefined;
  /** Whether the first line has the names of the columns. */
  readonly header?: boolean | undefined;
  /** How many lines to leave out at the start. */
  readonly skip?: number | undefined;
  /** The names of the columns, in place of those in the file. */
  readonly names?: readonly string[] | undefined;
  /** The types of some columns, by name: `{ price: 'DECIMAL(10, 2)' }`. */
  readonly types?: Readonly<Record<string, string>> | undefined;
  /** All columns with their types, by name and in order. DuckDB then guesses none. */
  readonly columns?: Readonly<Record<string, string>> | undefined;
  /** The types that DuckDB may guess. */
  readonly auto_type_candidates?: readonly string[] | undefined;
  /** Makes every column text. */
  readonly all_varchar?: boolean | undefined;
  /** How many rows DuckDB looks at to guess the types. `-1` is all of them. */
  readonly sample_size?: number | undefined;
  /** What comes before the decimals: `','` for `3,50`. */
  readonly decimal_separator?: string | undefined;
  /** What groups the digits: `'.'` for `1.234,50`. */
  readonly thousands?: string | undefined;
  /** How a day is written: `'%d.%m.%Y'` for `31.12.2025`. */
  readonly dateformat?: string | undefined;
  /** How a time is written: `'%d.%m.%Y %H:%M'` for `31.12.2025 14:30`. */
  readonly timestampformat?: string | undefined;
  /** The text, or the texts, that stand for `NULL`. */
  readonly nullstr?: string | readonly string[] | undefined;
  readonly quote?: string | undefined;
  readonly escape?: string | undefined;
  /** What starts a comment, which is left out. */
  readonly comment?: string | undefined;
  /** What ends a line: `'\\n'`, `'\\r\\n'` or `'\\r'`, with the backslashes. */
  readonly new_line?: string | undefined;
  /** Fills rows that are too short with `NULL`. For values with line breaks, it needs `parallel: false`. */
  readonly null_padding?: boolean | undefined;
  readonly parallel?: boolean | undefined;
  /** With `false`, DuckDB also takes rows that break the rules for CSV, such as an open quote. */
  readonly strict_mode?: boolean | undefined;
  /** The longest line, in bytes. */
  readonly max_line_size?: number | undefined;
  /** Leaves out the rows that DuckDB cannot read. Let `onRejectedRows` tell you which. */
  readonly ignore_errors?: boolean | undefined;
  /**
   * DuckDB itself reads `'utf-8'`, `'utf-16'` and `'latin-1'`. Any other that a `TextDecoder` of the
   * browser knows, such as `'windows-1250'`, works for a file that the page has in memory: that of
   * `fromHttp()` or of your own loader. The page then holds it several times for a moment.
   */
  readonly encoding?: string | undefined;
  /** `'gzip'` or `'zstd'`, when the name of the file does not say so. */
  readonly compression?: string | undefined;
  /** Where DuckDB puts the rows that it leaves out: a temporary table. `onRejectedRows` reads one of its own. */
  readonly rejects_table?: string | undefined;
  /** Where DuckDB puts how it read the file with those: another temporary table. */
  readonly rejects_scan?: string | undefined;
}

/** A row that DuckDB left out of a table. */
export interface RejectedRow {
  /** Its line in the file, from 1 on, with the header. */
  readonly line: number;
  /** Why, as DuckDB says it. */
  readonly reason: string;
  /** The column whose value did not fit, if it was one. */
  readonly column?: string | undefined;
  /** The row as it is in the file. */
  readonly text: string;
}

/** The rows of a CSV file that DuckDB left out, with `ignore_errors`. */
export interface RejectedRows {
  /** How many there are. */
  readonly count: number;
  /** The first ten. */
  readonly first: readonly RejectedRow[];
}

/** How to load a file that is CSV. */
export interface CsvLoadOptions {
  /** How DuckDB reads the file, when it is CSV: `{ delim: ';', decimal_separator: ',' }`. */
  readonly csv?: CsvOptions | undefined;
  /**
   * With `csv: { ignore_errors: true }`: gets the rows that DuckDB left out, each time that it has
   * read a file, also when there are none. It is called in an injection context, so it can
   * `inject()` a service of the app. What it throws goes to the `ErrorHandler`.
   */
  readonly onRejectedRows?: ((rejected: RejectedRows) => void) | undefined;
}
