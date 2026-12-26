import {
  DestroyRef,
  Injector,
  NgZone,
  PLATFORM_ID,
  ResourceParamsContext,
  assertInInjectionContext,
  computed,
  effect,
  inject,
  resource,
  signal,
  untracked,
} from '@angular/core';
import { isSqlQuery, sameQuery, sql, sqlIdentifier } from '../../core/sql/sql';
import { SqlQuery } from '../../core/sql/types';
import { DuckDB } from '../../database/duckdb/duckdb';
import { TemporaryTable } from './temporary-table';
import {
  TableRequest,
  TableResourceOptions,
  TableResourceRef,
  TableResourceSource,
} from './types';

/**
 * Creates a resource that holds a table for as long as the component lives: of a file that people
 * picked, of the rows of a query, or of rows that the app has. Its value is the name of the table, for the `sql` tag.
 *
 * Take it into a query with `chain()`. The query then waits for the table, has its error, and runs
 * again when there is a new one. The table has a new name each time, so two components never share
 * one.
 *
 * The table is a temporary one, which other tabs do not see and no database keeps. It is dropped
 * when the source gives something else or nothing, and when the injector is destroyed, but not
 * before the queries that were called on it are through. DuckDB then uses its memory for other data.
 *
 * DuckDB reads a file part by part, from where it is. With `view: true` it does not load the file
 * into a table: each query reads what it needs.
 *
 * Of rows, as from a signal, a store or `httpResource()`, each column gets the type that all its
 * values have: `BIGINT`, `DOUBLE`, `VARCHAR`, `BOOLEAN`, `TIMESTAMP` in UTC for a `Date`, a list or
 * a `STRUCT`. A column with nothing but `null` is `VARCHAR`. Values that have no type in common are
 * an error, and so is an empty list: give `types` for those. A new array is a new table. The rows
 * are written as text on the main thread, so load many of them from a file.
 *
 * When DuckDB starts again, after its worker failed or as the tab that ran a shared database closed,
 * the table is made again. On the server, the resource stays `idle`.
 *
 * Must be called in an injection context, unless `options.injector` is given.
 *
 * @example
 * ```ts
 * readonly file = input<File>();
 * readonly orders = tableResource(() => this.file());
 * readonly rows = sqlResource<Order>(
 *   ({ sql, chain }) => sql`SELECT * FROM ${chain(this.orders)} LIMIT 100`,
 * );
 *
 * // Of a query that is slow, for others that are not.
 * readonly totals = tableResource(
 *   ({ sql, table }) => sql`SELECT day, sum(amount) AS total FROM ${table('orders')} GROUP BY day`,
 * );
 *
 * // Of rows that the app has.
 * readonly cart = tableResource(() => this.store.items(), { types: { sku: 'VARCHAR' } });
 * ```
 */
export function tableResource(
  source: TableResourceSource,
  options: TableResourceOptions = {},
): TableResourceRef {
  if (!options.injector) assertInInjectionContext(tableResource);
  const injector = options.injector ?? inject(Injector);
  const duckdb = injector.get(DuckDB);
  const zone = injector.get(NgZone);
  const onServer = injector.get(PLATFORM_ID) === 'server';
  const reloads = signal(0);

  /** The table that DuckDB has, or is making. */
  let current: TemporaryTable | undefined;
  const release = () => {
    const dropped = current;
    current = undefined;
    // Nothing on the page waits for it.
    void zone.runOutsideAngular(() => dropped?.drop());
  };

  let context: ResourceParamsContext;
  // A signal of its own, so that `source` does not run each time that DuckDB's status changes.
  const wanted = computed<TableRequest | undefined>(
    () => {
      const versions = [reloads()];
      const table = (...parts: [string, ...string[]]) => {
        versions.push(duckdb.tableVersion(...parts));
        return sqlIdentifier(...parts);
      };
      const data = source({ ...context, sql, table });
      return data ? { data, versions: versions.join() } : undefined;
    },
    { equal: sameRequest },
  );
  let last: TableRequest | undefined;
  let request: TableRequest | undefined;

  const made = resource<SqlQuery, TableRequest | undefined>({
    params: (paramsContext) => {
      if (onServer) return undefined;
      context = paramsContext;
      const next = wanted();
      // DuckDB has started again, without the table. When it failed and nobody has started it since,
      // this does not either: the table may be what it failed on.
      duckdb.sessions();
      const lost = duckdb.status() !== 'error' && current?.lost;
      // Angular compares them by identity.
      if (lost || next !== last) request = next && { ...next };
      last = next;
      return request;
    },
    loader: ({ params }) => {
      // Before the new one is made: no query can ask for it any more, and the browser never gets
      // back the memory that DuckDB takes for both.
      release();
      current = new TemporaryTable(duckdb, params.data, options, injector);
      return current.create();
    },
    injector,
    debugName: options.debugName ?? 'tableResource',
  });

  effect(
    () => {
      const status = made.status();
      // Then no load comes that would drop it.
      if (status === 'idle' || status === 'error') release();
    },
    { injector },
  );
  injector.get(DestroyRef).onDestroy(release);

  return Object.assign(made, {
    // Angular's own would keep the name of a table that is about to be dropped.
    reload: () => {
      const status = untracked(made.status);
      if (status === 'idle' || status === 'loading') return false;
      reloads.update((count) => count + 1);
      return true;
    },
  });
}

/** Whether the table of one is as good as that of the other. */
function sameRequest(
  a: TableRequest | undefined,
  b: TableRequest | undefined,
): boolean {
  if (!a || !b) return a === b;
  if (a.versions !== b.versions) return false;
  return isSqlQuery(a.data) && isSqlQuery(b.data)
    ? sameQuery(a.data, b.data)
    : a.data === b.data;
}
