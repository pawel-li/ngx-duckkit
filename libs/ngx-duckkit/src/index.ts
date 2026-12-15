// The public API, grouped by layer. Each layer imports only from the layers below it.

// resource: what components call.
export { sqlResource } from './lib/resource/sql-resource/sql-resource';
export type {
  SqlResourceContext,
  SqlResourceOptions,
  SqlResourceQuery,
} from './lib/resource/sql-resource/types';

// database: DuckDB-WASM inside Angular.
export {
  DuckDB,
  SqlQueryError,
  provideDuckDB,
} from './lib/database/duckdb/duckdb';
export type {
  DuckDBInitContext,
  DuckDBOptions,
  DuckDBStatus,
  QueryOptions,
} from './lib/database/duckdb/types';
export {
  instantiateDuckDB,
  selfHostedBundles,
} from './lib/database/instantiate/instantiate';
export type { InstantiateDuckDBOptions } from './lib/database/instantiate/types';

// core: plain TypeScript, no Angular or DuckDB-WASM.
export { isSqlQuery, sql, toSqlQuery } from './lib/core/sql/sql';
export type {
  SqlInput,
  SqlParam,
  SqlQuery,
  SqlQueryInit,
  SqlTag,
  SqlValue,
} from './lib/core/sql/types';
export { tableToRows } from './lib/core/rows/rows';
export type { ArrowTable, BigIntMode, SqlRow } from './lib/core/rows/types';
export { parseRows, SqlRowValidationError } from './lib/core/schema/schema';
export type {
  SqlRowParser,
  SqlRowSchema,
  StandardSchemaV1,
  StandardSchemaV1Issue,
} from './lib/core/schema/types';
