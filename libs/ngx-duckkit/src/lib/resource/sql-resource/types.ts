import {
  Injector,
  Resource,
  ResourceParamsContext,
  ResourceRef,
  Signal,
  ValueEqualityFn,
} from '@angular/core';
import { SqlRow } from '../../core/rows/types';
import {
  SqlRowParser,
  SqlRowParserOptions,
  StandardSchemaV1,
} from '../../core/schema/types';
import { SqlQuery, SqlQueryInit, SqlTag } from '../../core/sql/types';

/** Read-only view of a {@link SqlResourceRef}, with a non-throwing `safeValue` signal. */
export interface SqlResource<T> extends Resource<T> {
  /**
   * Like `value()`, except it returns `defaultValue` (or `undefined`) instead of throwing when
   * `status()` is `'error'`.
   */
  readonly safeValue: Signal<T>;
  hasValue(
    this: T extends undefined ? this : never,
  ): this is SqlResource<Exclude<T, undefined>>;
  hasValue(): boolean;
}

/** Angular `ResourceRef` returned by {@link sqlResource}, extended with `safeValue`. */
export interface SqlResourceRef<T> extends ResourceRef<T> {
  /**
   * Like `value()`, except it returns `defaultValue` (or `undefined`) instead of throwing when
   * `status()` is `'error'`.
   */
  readonly safeValue: Signal<T>;
  hasValue(
    this: T extends undefined ? this : never,
  ): this is SqlResourceRef<Exclude<T, undefined>>;
  hasValue(): boolean;
  asReadonly(): SqlResource<T>;
}

/**
 * Options for {@link sqlResource}. A row parser is not one of them: it is `sqlResource()`'s
 * second argument, and the options come third.
 */
export interface SqlResourceOptions<T> {
  /** Value of the resource while it is idle or loading, and after `destroy()`. Defaults to `undefined`. */
  defaultValue?: NoInfer<T[]> | undefined;
  /**
   * Whether `value()` holds the last rows while a new query runs, instead of `defaultValue`, so
   * that a table does not flash empty. `status()` is `loading` as without it. Rows from `set()`
   * count too. The rows are forgotten when the resource goes `idle`; after an error, the next
   * load shows the last good ones again. Defaults to `false`.
   */
  keepPrevious?: boolean | undefined;
  /** Equality function for the rows; when it says two results are equal, `value()` does not notify. */
  equal?: ValueEqualityFn<T[]> | undefined;
  /**
   * How long DuckDB may take for the query, in milliseconds. After that, the resource is in the `error`
   * state with a `DuckkitError` (`query-timeout`), and `reload()` tries again. It does not count while
   * the query waits for others, and DuckDB goes on with it: see `timeout` in `QueryOptions`.
   */
  timeout?: number | undefined;
  /** Injector to create the resource in. Defaults to the current injection context. */
  injector?: Injector | undefined;
  /**
   * Name of the resource in Angular DevTools. Defaults to the SQL text for a query that never
   * changes, and to `sqlResource` otherwise. The `log` of `provideDuckDB()` gets only one that you
   * give.
   */
  debugName?: string | undefined;
}

/**
 * Options for `sqlResource.first()` and `sqlResource.scalar()`: those of {@link sqlResource}, but
 * for one row or one value instead of a list.
 */
export interface SqlResourceValueOptions<T>
  extends Omit<SqlResourceOptions<T>, 'defaultValue' | 'equal'> {
  /**
   * Value of the resource while it is idle or loading, after `destroy()`, and when the query gives
   * no row. It does not take the place of a `NULL`. Defaults to `undefined`.
   */
  defaultValue?: NoInfer<T> | undefined;
  /** Equality function for the row or value; when it says two are equal, `value()` does not notify. */
  equal?: ValueEqualityFn<T> | undefined;
}

/** What a {@link SqlResourceQuery} function receives: Angular's params context, plus the tag and `table()`. */
export interface SqlResourceContext extends ResourceParamsContext {
  /** The `sql` tag, so a query needs no import of its own. */
  readonly sql: SqlTag;
  /**
   * The quoted name of a table, for the `sql` tag, which also runs the query again each time
   * `DuckDB.refresh()`, or a query with the table in its `changes`, has changed that table. Pass
   * multiple parts for another schema, such as `table('analytics', 'orders')`.
   *
   * @example
   * ```ts
   * sqlResource(({ sql, table }) => sql`SELECT * FROM ${table('orders')}`)
   * ```
   */
  readonly table: (...parts: [string, ...string[]]) => SqlQuery;
}

/**
 * The query for {@link sqlResource}:
 *
 * - a {@link SqlQuery}, for a query that never changes;
 * - a reactive function that builds the query with the `sql` tag it receives. It runs again
 *   when a signal it reads changes. When it returns `undefined` or `null`, the resource goes `idle`
 *   and runs nothing.
 *
 * Neither form takes a string, so a value can never be pasted
 * into SQL text by mistake. To run text built at run time, such as a query typed into an SQL
 * editor, pass it through `toSqlQuery()`.
 */
export type SqlResourceQuery =
  | SqlQueryInit
  | ((context: SqlResourceContext) => SqlQuery | null | undefined);

/** The type of {@link sqlResource}, which can be called and has `first()` and `scalar()`. */
export interface SqlResourceFn {
  <Row = SqlRow>(
    query: SqlResourceQuery,
    options: SqlResourceOptions<Row> & { defaultValue: NoInfer<Row[]> },
  ): SqlResourceRef<Row[]>;
  // Standard Schemas come before other parsers: an ArkType schema is also a function, whose
  // return type includes its errors, and would otherwise add them to the row type.
  <T>(
    query: SqlResourceQuery,
    schema: StandardSchemaV1<unknown, T>,
    options: SqlResourceOptions<T> &
      SqlRowParserOptions & { defaultValue: NoInfer<T[]> },
  ): SqlResourceRef<T[]>;
  <T>(
    query: SqlResourceQuery,
    schema: StandardSchemaV1<unknown, T>,
    options?: SqlResourceOptions<T> & SqlRowParserOptions,
  ): SqlResourceRef<T[] | undefined>;
  <T>(
    query: SqlResourceQuery,
    parse: SqlRowParser<T>,
    options: SqlResourceOptions<T> &
      SqlRowParserOptions & { defaultValue: NoInfer<T[]> },
  ): SqlResourceRef<T[]>;
  <T>(
    query: SqlResourceQuery,
    parse: SqlRowParser<T>,
    options?: SqlResourceOptions<T> & SqlRowParserOptions,
  ): SqlResourceRef<T[] | undefined>;
  <Row = SqlRow>(
    query: SqlResourceQuery,
    options?: SqlResourceOptions<Row>,
  ): SqlResourceRef<Row[] | undefined>;

  /**
   * As `sqlResource()`, for a query of which you want one row: `value()` is the first row, and not a
   * list. It is `undefined`, or your `defaultValue`, when the query gives no row.
   *
   * The type parameter is the type of the row, as for `sqlResource()`. A row parser checks only
   * this row.
   *
   * It does not change your SQL, and DuckDB sends every row that the query gives. So write `LIMIT 1`
   * when there can be more, with an `ORDER BY` that says which one comes first.
   *
   * @example
   * ```ts
   * readonly order = sqlResource.first<Order>(({ sql }) => sql`SELECT * FROM orders WHERE id = ${this.id()}`);
   * ```
   */
  first<Row = SqlRow>(
    query: SqlResourceQuery,
    options: SqlResourceValueOptions<Row> & { defaultValue: NoInfer<Row> },
  ): SqlResourceRef<Row>;
  first<T>(
    query: SqlResourceQuery,
    schema: StandardSchemaV1<unknown, T>,
    options: SqlResourceValueOptions<T> & { defaultValue: NoInfer<T> },
  ): SqlResourceRef<T>;
  first<T>(
    query: SqlResourceQuery,
    schema: StandardSchemaV1<unknown, T>,
    options?: SqlResourceValueOptions<T>,
  ): SqlResourceRef<T | undefined>;
  first<T>(
    query: SqlResourceQuery,
    parse: SqlRowParser<T>,
    options: SqlResourceValueOptions<T> & { defaultValue: NoInfer<T> },
  ): SqlResourceRef<T>;
  first<T>(
    query: SqlResourceQuery,
    parse: SqlRowParser<T>,
    options?: SqlResourceValueOptions<T>,
  ): SqlResourceRef<T | undefined>;
  first<Row = SqlRow>(
    query: SqlResourceQuery,
    options?: SqlResourceValueOptions<Row>,
  ): SqlResourceRef<Row | undefined>;

  /**
   * As `sqlResource()`, for a query that gives one value, such as a `count(*)`: `value()` is the
   * only column of the first row. It is `undefined`, or your `defaultValue`, when there is no row.
   *
   * The type parameter is the type of the value, and nothing checks it. A `NULL` stays `null`, also
   * with a `defaultValue`: `sum()` and `max()` give one when there are no rows to look at. Add
   * `null` to the type, or use `coalesce()` in SQL.
   *
   * A row with more than one column puts the resource in the `error` state with a `SqlResultError`
   * (`too-many-columns`).
   *
   * @example
   * ```ts
   * readonly count = sqlResource.scalar<number>(({ sql }) => sql`SELECT count(*) FROM orders`, { defaultValue: 0 });
   * ```
   */
  scalar<T = unknown>(
    query: SqlResourceQuery,
    options: SqlResourceValueOptions<T> & { defaultValue: NoInfer<T> },
  ): SqlResourceRef<T>;
  scalar<T = unknown>(
    query: SqlResourceQuery,
    options?: SqlResourceValueOptions<T>,
  ): SqlResourceRef<T | undefined>;
}
