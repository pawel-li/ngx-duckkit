import { SQL_PLACES, SQL_QUERY } from './constants';

/**
 * A value for a query, in the place of a `?`.
 *
 * - A whole number or a `bigint` is an `INTEGER` for DuckDB, or a `BIGINT` or `HUGEINT` if it is
 *   too large for one. Any other number is a `DOUBLE`, also a whole one from 2^53 on, as
 *   JavaScript no longer has those exactly. In a query written by hand, each number is a `DOUBLE`.
 * - `null`, `undefined` and `NaN` are `NULL`. `Infinity` works with `FLOAT` and `DOUBLE`; for
 *   other types DuckDB rejects the query, as they have no infinity.
 * - A `Date` is sent as its instant in UTC (`toISOString()`), which DuckDB casts to the column's
 *   type: right for a `TIMESTAMPTZ`, and for a `Date` made from a value read from a row. A date
 *   picked in the browser's time zone is not midnight UTC, and east of UTC it lands on the day
 *   before in a `DATE` column; pass `'YYYY-MM-DD'` text for those, and wall-clock text such as
 *   `'2024-01-15 10:00:00'` for a `TIMESTAMP`.
 * - A `Uint8Array` is a `BLOB`. A query written by hand cannot have one.
 */
export type SqlParam =
  | string
  | number
  | boolean
  | bigint
  | Date
  | Uint8Array
  | null
  | undefined;

/**
 * A value that can be interpolated into the {@link sql} tag. A query can be nested only if this
 * library built it, so text from anywhere else is always bound as a value, never run as SQL.
 */
export type SqlValue = SqlParam | SqlQuery | readonly SqlParam[];

/**
 * SQL text with `?` placeholders and the values to bind to them, in order, as written by hand.
 * {@link toSqlQuery} and `DuckDB.query()` take one; prefer the {@link sql} tag, so values never
 * end up in the text.
 */
export interface SqlQueryInit {
  readonly text: string;
  readonly params: readonly SqlParam[];
}

/**
 * A query built by the {@link sql} tag or {@link toSqlQuery}: SQL text with `?` placeholders and
 * the values to bind to them, frozen and marked so that the tag can nest it in another query.
 */
export interface SqlQuery extends SqlQueryInit {
  readonly [SQL_QUERY]: true;
}

/** What {@link toSqlQuery} takes: SQL text, a {@link SqlQuery}, or a {@link SqlQueryInit}. */
export type SqlInput = string | SqlQueryInit;

/**
 * The type of the {@link sql} tag, for code that is handed the tag rather than importing it,
 * such as a helper that builds a shared `WHERE` clause.
 */
export interface SqlTag {
  (strings: TemplateStringsArray, ...values: readonly SqlValue[]): SqlQuery;
  /** Joins fragments or values with a separator (defaults to `', '`). Alias for {@link sqlJoin}. */
  readonly join: (parts: readonly SqlValue[], separator?: SqlQuery) => SqlQuery;
}

/** A query that may know where its values are, as those from the {@link sql} tag do. */
export interface PlacedQuery extends SqlQuery {
  /**
   * Where the `?` of each value is in `text`, or -1 for one from a part written by hand. A copy
   * of the query may have another text, for which this is worth nothing.
   */
  readonly [SQL_PLACES]?:
    | {
        readonly text: string;
        readonly at: readonly number[];
      }
    | undefined;
}

/** A value as SQL and JSON have it, which know no `Date`, `NaN` or `undefined`. */
export type PlainValue = string | number | bigint | boolean | Uint8Array | null;

/** A value, with where its `?` is in the text, or -1 if nobody knows. */
export interface PlacedValue {
  readonly value: PlainValue;
  readonly at: number;
}

/** What DuckDB gets for a query. */
export interface SentQuery {
  readonly text: string;
  readonly params: readonly (string | number | boolean | null)[];
  /** Where in the text of the query an index in this text is. */
  indexInQuery(index: number): number;
}
