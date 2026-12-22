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

/** The units of an Arrow `Time` type (the `TimeUnit` enum in its `Schema.fbs`). */
export const ARROW_TIME_UNIT = {
  SECOND: 0,
  MILLISECOND: 1,
  MICROSECOND: 2,
  NANOSECOND: 3,
} as const;
