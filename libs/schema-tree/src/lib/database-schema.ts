import {
  Injector,
  Signal,
  assertInInjectionContext,
  computed,
  inject,
} from '@angular/core';
import { sql, sqlResource } from 'ngx-duckkit';
import { toCompletion, toSchemaTree } from './schema-nodes';
import { SchemaCompletion, SchemaNode, SchemaRow } from './types';

/** Options for {@link databaseSchema}. */
export interface DatabaseSchemaOptions {
  /** Needed only outside an injection context. */
  readonly injector?: Injector;
}

/** What is in the database: see {@link databaseSchema}. */
export interface DatabaseSchema {
  /** The databases that hold tables or views. They stay while a reload runs. */
  readonly nodes: Signal<readonly SchemaNode[]>;
  /** Table and column names, for an SQL editor's completion. */
  readonly completion: Signal<SchemaCompletion>;
  readonly isLoading: Signal<boolean>;
  readonly error: Signal<Error | undefined>;
  /** Reads the schema again. Call it after creating, changing or dropping a table. */
  reload(): void;
}

/** Every table and view people made, a row per column. One without columns to show has one row. */
const SCHEMA_QUERY = sql`
  SELECT
    t.database_name AS database,
    t.schema_name AS schema,
    t.name AS "table",
    t.kind,
    t.row_count,
    c.column_name AS "column",
    c.data_type,
    c.is_nullable AS nullable
  FROM (
    SELECT database_name, schema_name, table_name AS name, 'table' AS kind, estimated_size AS row_count
    FROM duckdb_tables() WHERE NOT internal
    UNION ALL
    SELECT database_name, schema_name, view_name, 'view', NULL
    FROM duckdb_views() WHERE NOT internal
  ) t
  LEFT JOIN duckdb_columns() c
    ON c.database_name = t.database_name
    AND c.schema_name = t.schema_name
    AND c.table_name = t.name
  ORDER BY t.database_name, t.schema_name, t.name, c.column_index`;

/**
 * Reads which tables, views and columns the database has. Call it where you can call `inject()`.
 *
 * DuckDB does not tell when that changes, so call `reload()` after a query that may change it.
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
  const rows = sqlResource<SchemaRow>(SCHEMA_QUERY, {
    injector: options.injector ?? inject(Injector),
    debugName: 'databaseSchema',
  });
  const nodes = computed(() =>
    toSchemaTree(rows.hasValue() ? rows.value() : []),
  );
  return {
    nodes,
    completion: computed(() => toCompletion(nodes())),
    isLoading: rows.isLoading,
    error: rows.error,
    reload: () => void rows.reload(),
  };
}
