import {
  Injector,
  Signal,
  assertInInjectionContext,
  computed,
  effect,
  inject,
  linkedSignal,
  resource,
  untracked,
} from '@angular/core';
import { DuckDB, SqlQuery, SqlRow, sql, sqlResource } from 'ngx-duckkit';
import { toCompletion, toSchemaTree } from './schema-nodes';
import { SchemaCompletion, SchemaNode, SchemaRow } from './types';

/** Structural handle accepted by {@link DatabaseSchemaOptions.runner}, such as `sqlRunner()`. */
export interface SchemaRunner {
  /** @internal Runs a read-only schema query on the runner's connection once open. */
  readSchema?(
    query: SqlQuery,
    signal: AbortSignal,
  ): Promise<readonly SqlRow[] | undefined>;
}

/** Options for {@link databaseSchema}. */
export interface DatabaseSchemaOptions {
  /**
   * Optional `sqlRunner()` whose private connection is queried once open, so temporary tables
   * created in the editor appear in the tree and editor completions.
   */
  readonly runner?: SchemaRunner | undefined;
  /** Needed only outside an injection context. */
  readonly injector?: Injector | undefined;
}

/** What is in the database: see {@link databaseSchema}. */
export interface DatabaseSchema {
  /** The databases that hold tables or views. They stay while a reload runs. */
  readonly nodes: Signal<readonly SchemaNode[]>;
  /** Table and column names, for an SQL editor's completion. */
  readonly completion: Signal<SchemaCompletion>;
  readonly isLoading: Signal<boolean>;
  readonly error: Signal<Error | undefined>;
  /** Reads the schema again, for a change that `DuckDB` was not told of. */
  reload(): void;
}

/**
 * Every table and view people made, a row per column. One without columns to show has one row.
 * The count is a `DOUBLE`, which stays a number with `bigint: 'bigint'`. `ngx_duckkit` is where
 * `DuckDB` keeps when it loaded the app's tables. Those of `tableResource()` start with
 * `ngx-duckkit-`: they have a new name each time, and only the queries of the app find them.
 */
const SCHEMA_QUERY = sql`
  SELECT
    t.database_name AS database,
    current_database() AS current_database,
    t.schema_name AS schema,
    t.name AS "table",
    t.kind,
    t.row_count,
    c.column_name AS "column",
    c.data_type,
    c.is_nullable AS nullable
  FROM (
    SELECT database_name, schema_name, table_name AS name, 'table' AS kind, estimated_size::DOUBLE AS row_count
    FROM duckdb_tables() WHERE NOT internal AND schema_name <> 'ngx_duckkit'
    UNION ALL
    SELECT database_name, schema_name, view_name, 'view', NULL
    FROM duckdb_views() WHERE NOT internal
  ) t
  LEFT JOIN duckdb_columns() c
    ON c.database_name = t.database_name
    AND c.schema_name = t.schema_name
    AND c.table_name = t.name
  WHERE NOT starts_with(t.name, 'ngx-duckkit-')
  ORDER BY t.database_name, t.schema_name, t.name, c.column_index`;

/**
 * Reads which tables, views and columns the database has. Call it where you can call `inject()`.
 *
 * It follows by itself what runs in the SQL editor, uploads, `refresh()`, and queries with `changes`,
 * also those of other tabs that share the database. DuckDB does not tell of any other change, so
 * call `reload()` after that. It also reads again when DuckDB has started again after its worker
 * failed.
 *
 * @example
 * ```ts
 * readonly schema = databaseSchema();
 * ```
 * ```html
 * <dk-schema-tree [nodes]="schema.nodes()" />
 * ```
 */
export function databaseSchema(
  options: DatabaseSchemaOptions = {},
): DatabaseSchema {
  if (!options.injector) assertInInjectionContext(databaseSchema);
  const injector = options.injector ?? inject(Injector);
  const duckdb = injector.get(DuckDB);
  const runner = options.runner;
  const rows = runner
    ? resource({
        loader: async ({ abortSignal }) => {
          const fromRunner = await runner.readSchema?.(
            SCHEMA_QUERY,
            abortSignal,
          );
          return (fromRunner ??
            (await duckdb.query<SchemaRow>(SCHEMA_QUERY, {
              signal: abortSignal,
            }))) as SchemaRow[];
        },
        injector,
        debugName: 'databaseSchema',
      })
    : sqlResource<SchemaRow>(SCHEMA_QUERY, {
        injector,
        debugName: 'databaseSchema',
      });
  const known = runner
    ? linkedSignal<
        { status: string; value: readonly SchemaRow[] | undefined },
        readonly SchemaRow[]
      >({
        source: () => ({
          status: rows.status(),
          value: rows.hasValue() ? rows.value() : undefined,
        }),
        computation: ({ status, value }, previous) => {
          if (value !== undefined) return value;
          if (status === 'error') return [];
          return status === 'loading' || status === 'reloading'
            ? (previous?.value ?? [])
            : [];
        },
      })
    : computed(() => (rows.hasValue() ? rows.value() : []));
  const nodes = computed(() => toSchemaTree(known()));

  const { status, sessions } = duckdb;
  let started = false;
  let seen = untracked(() => {
    const current = sessions?.() ?? 0;
    return status() === 'ready' ? current : current + 1;
  });
  let pending = false;
  effect(
    () => {
      const session = sessions?.();
      if (status() !== 'ready') return;
      // Ready once more, so it failed or restarted in between. That can pass unseen: a query
      // that starts it again at once is faster than this effect, and a hidden shared tab
      // stays 'ready' when its host closes.
      const again =
        pending ||
        started ||
        (session !== undefined && session > seen) ||
        untracked(rows.status) === 'error';
      if (again && !rows.reload()) {
        // Still on the first load: retry once it settles, without starting another while loading.
        pending = true;
        rows.status();
        return;
      }
      pending = false;
      started = true;
      if (session !== undefined) seen = session;
    },
    { injector },
  );

  let read = untracked(() => duckdb.schemaVersion());
  effect(
    () => {
      const version = duckdb.schemaVersion();
      // What changes during a read may be missing in it, and reload() does nothing then: so this
      // waits, and reads once for all that changed meanwhile. After an error, the effect above reads
      // again, once DuckDB has started.
      if (rows.isLoading() || status() === 'error' || version === read) return;
      read = version;
      rows.reload();
    },
    { injector },
  );

  return {
    nodes,
    completion: computed(() =>
      toCompletion(nodes(), known()[0]?.current_database),
    ),
    isLoading: rows.isLoading,
    error: rows.error,
    reload: () => void rows.reload(),
  };
}
