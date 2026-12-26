import type { AsyncDuckDB } from '@duckdb/duckdb-wasm';
import { ArrowTable } from '../../core/rows/types';

/** The names of a database and a schema in it. */
export type TableSchema = readonly [database: string, schema: string];

/** A column of a table or a file, with the name of its DuckDB type. */
export interface TableColumn {
  readonly name: string;
  readonly type: string;
}

/** What creates a table: the database, and how to run SQL on it. */
export interface TableTarget {
  readonly db: AsyncDuckDB;
  readonly query: (text: string) => Promise<ArrowTable>;
  /** The database and schema to create it in, when that need not be the current one. */
  readonly schema?: TableSchema | undefined;
}
