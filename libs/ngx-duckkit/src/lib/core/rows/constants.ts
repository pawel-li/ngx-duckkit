/**
 * The Apache Arrow type IDs that {@link tableToRows} converts. The Arrow format fixes them (the
 * `Type` union in its `Schema.fbs`), so they are written out here instead of imported from
 * `apache-arrow`, which this library does not depend on. A test checks them against
 * apache-arrow's `Type` enum.
 */
export const ARROW_TYPE_ID = {
  DECIMAL: 7,
  DATE: 8,
  TIME: 9,
  TIMESTAMP: 10,
  INTERVAL: 11,
  LIST: 12,
  STRUCT: 13,
  UNION: 14,
  FIXED_SIZE_LIST: 16,
  MAP: 17,
} as const;

/** The Arrow type IDs whose values are plain already, which {@link tableToColumns} also names. */
export const ARROW_PLAIN_TYPE_ID = {
  /** How DuckDB returns an `ENUM`. Its values are read as text. */
  DICTIONARY: -1,
  INT: 2,
  FLOAT: 3,
  BINARY: 4,
  UTF8: 5,
  BOOL: 6,
} as const;

/** The units of an Arrow `Time` type (the `TimeUnit` enum in its `Schema.fbs`). */
export const ARROW_TIME_UNIT = {
  SECOND: 0,
  MILLISECOND: 1,
  MICROSECOND: 2,
  NANOSECOND: 3,
} as const;

/** The units of an Arrow `Date` type (the `DateUnit` enum in its `Schema.fbs`). */
export const ARROW_DATE_UNIT = { DAY: 0, MILLISECOND: 1 } as const;

/** The `precision` of an Arrow `FloatingPoint` type with 16 bits, kept as an integer. */
export const ARROW_HALF_PRECISION = 0;

/**
 * `'infinity'` as a `TIMESTAMP_NS`, in milliseconds: DuckDB stores it as the largest 64-bit
 * integer, which in nanoseconds reads as a date in 2262. In coarser units it is out of range.
 */
export const INFINITE_NANOSECONDS = Number(2n ** 63n - 1n) / 1_000_000;

/** A day in milliseconds: DuckDB's `DATE` counts days. */
export const DAY = 86_400_000;

/** The last moment that a JavaScript `Date` can hold, and with a minus the first, in milliseconds. */
export const MAX_DATE = 8.64e15;

/** Up to how many bytes a text has on average for the texts of a batch to be decoded together. */
export const SHORT_TEXT = 64;

/** Marks `SqlResultError` across copies of the library so {@link isSqlResultError} works without `instanceof`. */
export const SQL_RESULT_ERROR = Symbol.for('ngx-duckkit.sql-result-error');
