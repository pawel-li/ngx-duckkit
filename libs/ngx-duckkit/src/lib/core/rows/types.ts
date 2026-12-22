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

// Structural views of the Apache Arrow classes DuckDB-WASM returns, so that this library
// needs no direct dependency on `apache-arrow`.
export interface ArrowType {
  readonly typeId: number;
  readonly scale?: number;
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

/** The parts of an Apache Arrow `Table` that {@link tableToRows} reads. */
export interface ArrowTable {
  readonly numRows: number;
  readonly schema: { readonly fields: readonly ArrowField[] };
  getChildAt(index: number): ArrowVector | null;
}

/** The codes of a `SqlResultError`. */
export type SqlResultErrorCode =
  | typeof DUCKKIT_ERROR_CODE.DUPLICATE_COLUMNS
  | typeof DUCKKIT_ERROR_CODE.UNSUPPORTED_TYPE;
