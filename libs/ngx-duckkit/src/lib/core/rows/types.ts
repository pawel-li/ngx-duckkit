import { DUCKKIT_ERROR_CODE } from '../errors/constants';

/** A result row: column name to value. */
export type SqlRow = Record<string, unknown>;

/**
 * How to return 64-bit integers (`BIGINT`, `UBIGINT`, `HUGEINT`, and `count(*)`, which is a
 * `BIGINT`).
 *
 * - `'number'`: plain numbers, which work in templates, `JSON.stringify` and NgRx state. A value
 *   beyond `Number.MAX_SAFE_INTEGER` (2^53 - 1), as `hash()` and snowflake-style ids give, is a
 *   `SqlResultError` rather than a rounded number. Cast such a column to `VARCHAR` in SQL.
 * - `'bigint'`: exact `bigint` values, however small. `JSON.stringify` and Angular's number pipes
 *   throw on them.
 */
export type BigIntMode = 'number' | 'bigint';

/**
 * What the values of a column are in JavaScript, apart from `null`. It is not the DuckDB type,
 * which the result does not always tell: a `UUID` and an `ENUM` are a `'string'`.
 *
 * - `'date'`, `'timestamp'` and `'timestamptz'`: milliseconds since the epoch.
 * - `'time'`: milliseconds since midnight. A `TIMETZ` has lost its offset.
 * - `'list'`: an array. `'struct'` and `'map'`: an object.
 * - `'blob'`: a `Uint8Array`.
 * - `'other'`: anything else, such as a `UNION`, whose values differ in type.
 */
export type SqlColumnType =
  | 'number'
  | 'bigint'
  | 'string'
  | 'boolean'
  | 'date'
  | 'timestamp'
  | 'timestamptz'
  | 'time'
  | 'list'
  | 'struct'
  | 'map'
  | 'blob'
  | 'other';

/** A column of a result. */
export interface SqlColumn {
  readonly name: string;
  readonly type: SqlColumnType;
}

// Structural views of the Apache Arrow classes DuckDB-WASM returns, so that this library
// needs no direct dependency on `apache-arrow`.
export interface ArrowType {
  readonly typeId: number;
  /** For `Decimal` types: how many of the digits are behind the point. */
  readonly scale?: number | undefined;
  /** For `Float` types: 0 for half, 1 for single and 2 for double. */
  readonly precision?: number | undefined;
  /** For `Int` and `Decimal` types. */
  readonly bitWidth?: number | undefined;
  /** For `Timestamp` types: set for a `TIMESTAMPTZ`. */
  readonly timezone?: string | null | undefined;
  /** For `Time` and `Timestamp` types one of {@link ARROW_TIME_UNIT}, and for `Date` types one of {@link ARROW_DATE_UNIT}. */
  readonly unit?: number | undefined;
  readonly children?: readonly ArrowField[] | null | undefined;
}

export interface ArrowField {
  readonly name: string;
  readonly type: ArrowType;
}

export interface ArrowVector {
  get(index: number): unknown;
  /** The parts its values are in, one per batch of the result. */
  readonly data?: readonly ArrowData[] | undefined;
}

/** One part of a column, with Arrow's own buffers. */
export interface ArrowData {
  readonly length: number;
  /** Where it starts in the bitmaps, which hold one bit per value. */
  readonly offset: number;
  readonly nullCount: number;
  /** One bit per value: 0 for `NULL`. */
  readonly nullBitmap?: ArrayLike<number> | null | undefined;
  /** The values, or the bytes of text, as the array that goes with the type. */
  readonly values?: unknown;
  /** For text and lists: where each value starts, and where the last one ends. */
  readonly valueOffsets?: ArrayLike<number> | undefined;
  /** For an `ENUM`: its texts, which `values` has the indexes of. */
  readonly dictionary?: ArrowVector | undefined;
  /** For a list or a struct: its items, or its fields. */
  readonly children?: readonly ArrowData[] | undefined;
}

/** Reads the value at an index. It gives `undefined` for one that it cannot read. */
export type CellReader = (index: number) => unknown;

/** The parts of an Apache Arrow `Table` that {@link tableToRows} and {@link tableToColumns} read. */
export interface ArrowTable {
  readonly numRows: number;
  readonly schema: { readonly fields: readonly ArrowField[] };
  getChildAt(index: number): ArrowVector | null;
}

/** The codes of a `SqlResultError`. */
export type SqlResultErrorCode =
  | typeof DUCKKIT_ERROR_CODE.DUPLICATE_COLUMNS
  | typeof DUCKKIT_ERROR_CODE.TOO_MANY_COLUMNS
  | typeof DUCKKIT_ERROR_CODE.UNSUPPORTED_TYPE;
