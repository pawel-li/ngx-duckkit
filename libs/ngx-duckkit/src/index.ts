// The public API, grouped by layer. Each layer imports only from the layers below it.

// resource: what components call.
export { sqlResource } from './lib/resource/sql-resource/sql-resource';
export type {
  SqlResource,
  SqlResourceContext,
  SqlResourceFn,
  SqlResourceOptions,
  SqlResourceQuery,
  SqlResourceRef,
  SqlResourceValueOptions,
} from './lib/resource/sql-resource/types';
export { tableResource } from './lib/resource/table-resource/table-resource';
export type {
  TableResourceData,
  TableResourceOptions,
  TableResourceRef,
  TableResourceSource,
} from './lib/resource/table-resource/types';

// database: DuckDB-WASM inside Angular.
export { DuckDB, provideDuckDB } from './lib/database/duckdb/duckdb';
export {
  DuckDBStartError,
  SqlQueryError,
  isDuckDBStartError,
  isDuckkitError,
  isSqlQueryError,
} from './lib/database/errors/errors';
export type {
  AnyDuckkitError,
  DuckDBStartErrorCode,
  PlainDuckkitErrorCode,
} from './lib/database/errors/types';
export type {
  DuckDBInitContext,
  DuckDBStorage,
  InstantiateDuckDBOptions,
} from './lib/database/instantiate/types';
export type {
  DuckDBArrowTable,
  DuckDBOptions,
  DuckDBStatus,
  DuckDBTransaction,
  QueryOptions,
  TransactionOptions,
  TransactionQueryOptions,
} from './lib/database/duckdb/types';
export { logQueries } from './lib/database/log/log';
export type { QueryLogEntry } from './lib/database/log/types';
export { fromHttp } from './lib/database/from-http/from-http';
export type { FromHttpOptions } from './lib/database/from-http/types';
export { readCsv } from './lib/database/csv/csv';
export type {
  CsvLoadOptions,
  CsvOptions,
  RejectedRow,
  RejectedRows,
} from './lib/database/csv/types';
export { incremental } from './lib/database/incremental/incremental';
export type { IncrementalOptions } from './lib/database/incremental/types';
export type { RefreshOptions } from './lib/database/refresh/types';
export type {
  DuckDBIncrementalRefresh,
  DuckDBTableContext,
  DuckDBTableLoader,
  DuckDBTableOptions,
  DuckDBTableSource,
  DuckDBTables,
} from './lib/database/tables/types';
export type {
  DuckDBTableFile,
  DuckDBTableFormat,
} from './lib/database/files/types';
export {
  instantiateDuckDB,
  selfHostedBundles,
} from './lib/database/instantiate/instantiate';
export { opfs } from './lib/database/opfs/opfs';
export type { OpfsOptions } from './lib/database/opfs/types';

// core: plain TypeScript, no Angular or DuckDB-WASM.
export { DUCKKIT_ERROR_CODE } from './lib/core/errors/constants';
export { DuckkitError } from './lib/core/errors/errors';
export type { DuckkitErrorCode } from './lib/core/errors/types';
export { sqlLiteral } from './lib/core/sql/literals';
export {
  isSqlQuery,
  sql,
  sqlIdentifier,
  sqlJoin,
  toSqlQuery,
} from './lib/core/sql/sql';
export type {
  SqlInput,
  SqlParam,
  SqlQuery,
  SqlQueryInit,
  SqlTag,
  SqlValue,
} from './lib/core/sql/types';
export { tableToColumns, tableToRows } from './lib/core/rows/rows';
export type {
  ArrowTable,
  BigIntMode,
  SqlColumn,
  SqlColumnType,
  SqlResultErrorCode,
  SqlRow,
} from './lib/core/rows/types';
export { SqlResultError, isSqlResultError } from './lib/core/rows/errors';
export { parseRows } from './lib/core/schema/schema';
export {
  SqlRowValidationError,
  isSqlRowValidationError,
} from './lib/core/schema/errors';
export type {
  SqlRowParser,
  SqlRowParserOptions,
  SqlRowSchema,
  StandardSchemaV1,
  StandardSchemaV1Issue,
} from './lib/core/schema/types';
export type { DownloadProgress } from './lib/core/progress/types';
