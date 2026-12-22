import { SQL_QUERY } from './constants';

/**
 * A value that can be bound to a `?` placeholder in a query.
 *
 * `Date` is sent as its instant in UTC (`toISOString()`), which DuckDB casts to the column's
 * type: right for a `TIMESTAMPTZ`, and for a `Date` made from a value read from a row. A date
 * picked in the browser's time zone is not midnight UTC, and east of UTC it lands on the day
 * before in a `DATE` column; pass `'YYYY-MM-DD'` text for those, and wall-clock text such as
 * `'2024-01-15 10:00:00'` for a `TIMESTAMP`. `bigint` is sent as a number when it fits,
 * otherwise as a string.
 * `undefined` and `NaN` are bound as `NULL`. `Infinity` works with `FLOAT` and `DOUBLE`; for
 * other types DuckDB rejects the query, as they have no infinity.
 */
export type SqlParam =
  | string
  | number
  | boolean
  | bigint
  | Date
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
export type SqlTag = (
  strings: TemplateStringsArray,
  ...values: readonly SqlValue[]
) => SqlQuery;
