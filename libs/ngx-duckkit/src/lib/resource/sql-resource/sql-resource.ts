import {
  Injector,
  PLATFORM_ID,
  ResourceRef,
  assertInInjectionContext,
  inject,
  resource,
} from '@angular/core';
import { DuckDB } from '../../database/duckdb/duckdb';
import { SqlRow } from '../../core/rows/types';
import { isStandardSchema, parseRows } from '../../core/schema/schema';
import {
  SqlRowParser,
  SqlRowSchema,
  StandardSchemaV1,
} from '../../core/schema/types';
import { sameQuery, sql, sqlIdentifier, toSqlQuery } from '../../core/sql/sql';
import { SqlQuery } from '../../core/sql/types';
import { keepPreviousResource } from '../keep-previous/keep-previous';
import { KeepPreviousOptions } from '../keep-previous/types';
import { SqlResourceOptions, SqlResourceQuery } from './types';

/**
 * Creates a resource that runs a SQL query in the in-browser DuckDB database and holds its rows.
 *
 * The query function receives the `sql` tag, so values are bound as parameters without an
 * import. When it reads signals, the query runs again whenever they change, and a result
 * that arrives after a newer query started is dropped. It is a regular Angular
 * `ResourceRef`: `value()`, `status()`, `error()`, `isLoading()`, `hasValue()`, `reload()`,
 * `set()` and `destroy()` all work as for `resource()` and `httpResource()`.
 *
 * The second argument is either the options, or a row parser: a Standard Schema such as a
 * Zod, Valibot or ArkType schema, an object with a `parse(row)` method, or a function. The
 * row type is then the schema's output, or what the function returns. With a parser, the
 * options come third. A row that fails a Standard Schema puts the resource in
 * the `error` state with a `SqlRowValidationError`.
 *
 * Must be called in an injection context, unless `options.injector` is given. The database
 * is the `DuckDB` from that injector; configure it with `provideDuckDB()`.
 *
 * The query runs again only when its SQL or one of its values changed, or when a table that it
 * names with the `table()` it also receives did, by `DuckDB.refresh()` or by a query with that
 * table in its `changes`. On the server, where
 * DuckDB-WASM cannot run, the resource stays `idle` and holds its default value.
 *
 * With `keepPrevious: true`, `value()` holds the last rows while a new query runs.
 *
 * @example
 * ```ts
 * readonly minAmount = signal(100);
 * readonly orders = sqlResource<Order>(
 *   ({ sql }) => sql`SELECT * FROM orders WHERE amount >= ${this.minAmount()} ORDER BY amount DESC`,
 *   { defaultValue: [] },
 * );
 *
 * // Rows checked by a schema, and typed by it.
 * readonly paid = sqlResource(({ sql }) => sql`SELECT id, total FROM orders WHERE status = ${'paid'}`, PaidOrderSchema);
 * ```
 */
export function sqlResource<T = SqlRow>(
  query: SqlResourceQuery,
  options: SqlResourceOptions<T> & { defaultValue: NoInfer<T[]> },
): ResourceRef<T[]>;
// Standard Schemas come before other parsers: an ArkType schema is also a function, whose
// return type includes its errors, and would otherwise add them to the row type.
export function sqlResource<T>(
  query: SqlResourceQuery,
  schema: StandardSchemaV1<unknown, T>,
  options: SqlResourceOptions<T> & { defaultValue: NoInfer<T[]> },
): ResourceRef<T[]>;
export function sqlResource<T>(
  query: SqlResourceQuery,
  schema: StandardSchemaV1<unknown, T>,
  options?: SqlResourceOptions<T>,
): ResourceRef<T[] | undefined>;
export function sqlResource<T>(
  query: SqlResourceQuery,
  parse: SqlRowParser<T>,
  options: SqlResourceOptions<T> & { defaultValue: NoInfer<T[]> },
): ResourceRef<T[]>;
export function sqlResource<T>(
  query: SqlResourceQuery,
  parse: SqlRowParser<T>,
  options?: SqlResourceOptions<T>,
): ResourceRef<T[] | undefined>;
export function sqlResource<T = SqlRow>(
  query: SqlResourceQuery,
  options?: SqlResourceOptions<T>,
): ResourceRef<T[] | undefined>;
export function sqlResource<T>(
  query: SqlResourceQuery,
  parserOrOptions?: SqlRowParser<T> | SqlResourceOptions<T>,
  parserOptions?: SqlResourceOptions<T>,
): ResourceRef<T[] | undefined> {
  const [parser, options = {}] = isParser<T>(parserOrOptions)
    ? [parserOrOptions, parserOptions]
    : [undefined, parserOrOptions];
  if (!options.injector) assertInInjectionContext(sqlResource);
  const injector = options.injector ?? inject(Injector);
  const duckdb = injector.get(DuckDB);
  const onServer = injector.get(PLATFORM_ID) === 'server';
  const { equal } = options;
  const fixed = typeof query === 'function' ? undefined : toSqlQuery(query);
  // Returned again while the query stays the same, as Angular compares params by identity.
  let last: SqlQuery | undefined;
  // The versions of the tables it named with table(), in order.
  let lastVersions = '';

  const resourceOptions: KeepPreviousOptions<
    T[] | undefined,
    SqlQuery | undefined
  > = {
    params: (context) => {
      if (onServer) return undefined;
      const versions: number[] = [];
      const table = (name: string) => {
        versions.push(duckdb.tableVersion(name));
        return sqlIdentifier(name);
      };
      const next =
        typeof query === 'function'
          ? toSqlQuery(query({ ...context, sql, table }))
          : fixed;
      const refreshed = lastVersions !== (lastVersions = versions.join());
      if (next && last && sameQuery(next, last)) {
        // A copy, as the query function may return the same object each time.
        return refreshed ? (last = Object.freeze({ ...last })) : last;
      }
      return (last = next);
    },
    loader: async ({ params, abortSignal }) => {
      const rows = await duckdb.query(params, { signal: abortSignal });
      return parser ? parseRows(rows, parser) : (rows as T[]);
    },
    defaultValue: options.defaultValue,
    // Angular also compares the default value, which may be `undefined`; `equal` only sees rows.
    equal:
      equal &&
      ((a, b) => (a === undefined || b === undefined ? a === b : equal(a, b))),
    injector,
    // A query that never changes names the resource; pass debugName to name the others.
    debugName:
      options.debugName ??
      (fixed ? `sqlResource: ${fixed.text.slice(0, 80)}` : 'sqlResource'),
  };
  return options.keepPrevious
    ? keepPreviousResource(resourceOptions)
    : resource(resourceOptions);
}

/**
 * Whether `sqlResource()`'s second argument is a row parser rather than the options: a
 * function, a Standard Schema, or an object with a `parse` method, which options never have.
 */
function isParser<T>(value: unknown): value is SqlRowParser<T> {
  return (
    typeof value === 'function' ||
    isStandardSchema(value) ||
    typeof (value as Partial<SqlRowSchema<T>> | undefined)?.parse === 'function'
  );
}
