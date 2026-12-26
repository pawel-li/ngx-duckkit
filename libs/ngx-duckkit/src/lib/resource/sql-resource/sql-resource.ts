import {
  Injector,
  PLATFORM_ID,
  assertInInjectionContext,
  computed,
  inject,
  resource,
} from '@angular/core';
import { DuckDB } from '../../database/duckdb/duckdb';
import { DUCKKIT_ERROR_CODE } from '../../core/errors/constants';
import { SqlResultError } from '../../core/rows/errors';
import { SqlRow } from '../../core/rows/types';
import { isParser, parseRows } from '../../core/schema/schema';
import { SqlRowParser, SqlRowParserOptions } from '../../core/schema/types';
import { sameQuery, sql, sqlIdentifier, toSqlQuery } from '../../core/sql/sql';
import { SqlQuery } from '../../core/sql/types';
import { keepPreviousResource } from '../keep-previous/keep-previous';
import { KeepPreviousOptions } from '../keep-previous/types';
import {
  SqlResource,
  SqlResourceFn,
  SqlResourceOptions,
  SqlResourceQuery,
  SqlResourceRef,
  SqlResourceValueOptions,
} from './types';

/**
 * Creates a resource that runs a SQL query in the in-browser DuckDB database and holds its rows.
 *
 * The type parameter is the type of one row, and `value()` is a list of them. For a query that gives
 * one row, use `sqlResource.first()`, and for a single value, such as a `count(*)`,
 * `sqlResource.scalar()`.
 *
 * The query function receives the `sql` tag, so values are safe in it without an
 * import. When it reads signals, the query runs again whenever they change, and a result
 * that arrives after a newer query started is dropped. It is a regular Angular
 * `ResourceRef`: `value()`, `status()`, `error()`, `isLoading()`, `hasValue()`, `reload()`,
 * `set()` and `destroy()` all work as for `resource()` and `httpResource()`.
 *
 * The second argument is either the options, or a row parser: a Standard Schema such as a
 * Zod, Valibot or ArkType schema, an object with a `parse(row)` method, or a function. The
 * row type is then the schema's output, or what the function returns. With a parser, the
 * options come third. A row that fails a Standard Schema puts the resource in
 * the `error` state with a `SqlRowValidationError`. For a large result, `validate: 'first'` checks
 * only the first row.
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
// eslint-disable-next-line no-restricted-syntax -- It is a function, with two more on it.
export const sqlResource: SqlResourceFn = /* @__PURE__ */ (() => {
  // In a function marked as pure, as in httpResource(). A bundler keeps what is assigned to a
  // function, and so it would keep sqlResource() in an app that does not call it.
  const all = <T>(
    query: SqlResourceQuery,
    parserOrOptions?: SqlRowParser<T> | SqlResourceOptions<T>,
    parserOptions?: SqlResourceOptions<T> & SqlRowParserOptions,
  ) => {
    const [parser, options] = splitParser(parserOrOptions, parserOptions);
    return createResource<T[]>('sqlResource', query, options, (rows, ran) =>
      parser ? parseRows(rows, parser, ran, parserOptions) : (rows as T[]),
    );
  };

  const first = <T>(
    query: SqlResourceQuery,
    parserOrOptions?: SqlRowParser<T> | SqlResourceValueOptions<T>,
    parserOptions?: SqlResourceValueOptions<T>,
  ) => {
    const [parser, options] = splitParser(parserOrOptions, parserOptions);
    return createResource<T>(
      'sqlResource.first',
      query,
      options,
      async (rows, ran) => {
        if (rows.length === 0) return options?.defaultValue;
        const row = rows.slice(0, 1);
        return (parser ? await parseRows(row, parser, ran) : (row as T[]))[0];
      },
    );
  };

  const scalar = <T>(
    query: SqlResourceQuery,
    options?: SqlResourceValueOptions<T>,
  ) =>
    createResource<T>('sqlResource.scalar', query, options, ([row], ran) =>
      row ? (onlyValue(row, ran) as T) : options?.defaultValue,
    );

  return Object.assign(all, { first, scalar }) as SqlResourceFn;
})();

/** The parser and the options, of which the parser can be left out. */
function splitParser<T, O>(
  parserOrOptions: SqlRowParser<T> | O | undefined,
  parserOptions: O | undefined,
): [SqlRowParser<T> | undefined, O | undefined] {
  return isParser<T>(parserOrOptions)
    ? [parserOrOptions, parserOptions]
    : [undefined, parserOrOptions];
}

/** The resource behind `sqlResource()` and its helpers: `read` makes its value of the rows. */
function createResource<V>(
  name: string,
  query: SqlResourceQuery,
  options: SqlResourceValueOptions<V> = {},
  read: (
    rows: SqlRow[],
    query: SqlQuery,
  ) => V | undefined | Promise<V | undefined>,
): SqlResourceRef<V | undefined> {
  // Angular takes only the name of the function, for its message.
  if (!options.injector) assertInInjectionContext({ name } as () => void);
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
    V | undefined,
    SqlQuery | undefined
  > = {
    params: (context) => {
      if (onServer) return undefined;
      const versions: number[] = [];
      const table = (...parts: [string, ...string[]]) => {
        versions.push(duckdb.tableVersion(...parts));
        return sqlIdentifier(...parts);
      };
      const next =
        typeof query === 'function'
          ? toSqlQuery(query({ ...context, sql, table }) ?? undefined)
          : fixed;
      const refreshed = lastVersions !== (lastVersions = versions.join());
      if (next && last && sameQuery(next, last)) {
        // A copy, as the query function may return the same object each time.
        return refreshed ? (last = Object.freeze({ ...last })) : last;
      }
      return (last = next);
    },
    loader: async ({ params, abortSignal }) => {
      const { debugName, timeout } = options;
      const rows = await duckdb.query(params, {
        signal: abortSignal,
        timeout,
        debugName,
      });
      return read(rows, params);
    },
    defaultValue: options.defaultValue,
    // Angular also compares the default value, which may be `undefined`; `equal` only sees results.
    ...(equal && {
      equal: (a, b) =>
        a === undefined || b === undefined ? a === b : equal(a, b),
    }),
    injector,
    // A query that never changes names the resource; pass debugName to name the others.
    debugName:
      options.debugName ??
      (fixed ? `${name}: ${fixed.text.slice(0, 80)}` : name),
  };
  const base = options.keepPrevious
    ? keepPreviousResource(resourceOptions)
    : resource(resourceOptions);
  const safeValue = computed(() =>
    base.status() === 'error' ? options.defaultValue : base.value(),
  );
  let readonlyView: SqlResource<V | undefined> | undefined;
  return {
    value: base.value,
    status: base.status,
    error: base.error,
    isLoading: base.isLoading,
    snapshot: base.snapshot,
    hasValue: (() => base.hasValue()) as unknown as SqlResourceRef<
      V | undefined
    >['hasValue'],
    safeValue,
    set: (next) => base.set(next),
    update: (updater) => base.update(updater),
    reload: () => base.reload(),
    destroy: () => base.destroy(),
    asReadonly: () => {
      if (!readonlyView) {
        const inner = base.asReadonly();
        readonlyView = {
          value: inner.value,
          status: inner.status,
          error: inner.error,
          isLoading: inner.isLoading,
          snapshot: inner.snapshot,
          hasValue: (() => inner.hasValue()) as unknown as SqlResource<
            V | undefined
          >['hasValue'],
          safeValue,
        };
      }
      return readonlyView;
    },
  };
}

/** The value of a row with one column. */
function onlyValue(row: SqlRow, query: SqlQuery): unknown {
  const columns = Object.keys(row);
  if (columns.length > 1) {
    const names = columns.map((name) => `"${name}"`).join(', ');
    throw new SqlResultError(
      DUCKKIT_ERROR_CODE.TOO_MANY_COLUMNS,
      columns,
      `[ngx-duckkit] sqlResource.scalar() takes a query with one column, and this one has ${columns.length}: ${names}. Select only the one you need, or use sqlResource.first() for the whole row.`,
      { query },
    );
  }
  return Object.values(row)[0];
}
