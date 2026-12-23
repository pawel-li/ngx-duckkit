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
 * - `'bigint'`: exact `bigint` values.
 */
export type BigIntMode = 'number' | 'bigint';

/**
 * What the values of a column are in JavaScript, apart from `null`. It is not the DuckDB type,
 * which the result does not always tell: a `UUID` and an `ENUM` are a `'string'`.
 *
 * - `'date'`, `'timestamp'` and `'timestamptz'`: milliseconds since the epoch.
 * - `'time'`: milliseconds since midnight.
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
  readonly scale?: number;
  /** For `Int` types. */
  readonly bitWidth?: number;
  /** For `Timestamp` types: set for a `TIMESTAMPTZ`. */
  readonly timezone?: string | null;
  /** For `Time` types: one of {@link ARROW_TIME_UNIT}. */
  readonly unit?: number;
  readonly children?: readonly ArrowField[] | null;
}

export interface ArrowField {
  readonly name: string;
  readonly type: ArrowType;
}

export interface ArrowVector {
  get(index: number): unknown;
}

/** The parts of an Apache Arrow `Table` that {@link tableToRows} and {@link tableToColumns} read. */
export interface ArrowTable {
  readonly numRows: number;
  readonly schema: { readonly fields: readonly ArrowField[] };
  getChildAt(index: number): ArrowVector | null;
}

/** The codes of a `SqlResultError`. */
export type SqlResultErrorCode =
  | typeof DUCKKIT_ERROR_CODE.DUPLICATE_COLUMNS
  | typeof DUCKKIT_ERROR_CODE.UNSUPPORTED_TYPE;
