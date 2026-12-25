import { AbortSignals } from '../../core/tasks/types';
import { SqlQuery } from '../../core/sql/types';

/** What the `log` of `provideDuckDB()` gets for each query that DuckDB ran, once it has ended. */
export interface QueryLogEntry {
  /**
   * The query, as the app wrote it. Both its `params` and its `text` can hold personal data: a
   * text has what `sqlLiteral()` or `toSqlQuery()` put into it.
   */
  readonly query: SqlQuery;
  /** The `debugName` of the resource or of the call, if it has one. */
  readonly debugName: string | undefined;
  /** How many rows it gave. `undefined` after an error, and where the app gets none. */
  readonly rows: number | undefined;
  /**
   * How long it waited for its turn, in milliseconds: for the queries before it, and for DuckDB to
   * start, with its download, `tables` and `init`.
   */
  readonly waited: number;
  /** How long DuckDB took for it, in milliseconds. Making objects of the rows is not in it. */
  readonly took: number;
  /**
   * Why it failed. The message of a `SqlQueryError` has a part of the SQL as DuckDB got it, with
   * numbers in the place of their `?`. When DuckDB broke on the query, the caller gets a
   * `worker-failed`, and this is its `cause`.
   */
  readonly error: unknown;
}

/** The `log` of an app, for the queries of one started database. */
export interface QueryLog {
  /** Gives an entry to the app, and what that throws to its `ErrorHandler`. */
  readonly tell: (entry: QueryLogEntry) => void;
  /** Once one of these aborts, DuckDB does not say any more how a query ended. */
  readonly ends: AbortSignals;
}
