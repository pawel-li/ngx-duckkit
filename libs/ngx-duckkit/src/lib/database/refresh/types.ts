import { Injector } from '@angular/core';
import { AbortSignals } from '../../core/tasks/types';
import type { DuckDBSession } from '../duckdb/types';
import { DuckDBTableOptions, DuckDBTables, TableTarget } from '../tables/types';

/** Options for {@link DuckDB.refresh}. */
export interface RefreshOptions {
  /**
   * Loads the whole table also when it is `incremental`: for columns that are new on the server,
   * for rows that are gone from it without a mark, and to drop what people changed in the table.
   */
  readonly full?: boolean;
}

/** What refreshing needs of `DuckDB`. */
export interface RefreshHost {
  readonly tables: DuckDBTables;
  readonly injector: Injector;
  /** Aborts when the injector is destroyed. */
  readonly destroyed: AbortSignal;
  /** Starts DuckDB, if it has not started yet. */
  readonly start: () => Promise<DuckDBSession>;
  /** Has the resources that show a table run again. */
  readonly changed: (table: string) => void;
}

/** One call to `DuckDB.refresh()`. */
export interface Refresh {
  readonly name: string;
  /** Its place among all calls. */
  readonly call: number;
  readonly options: DuckDBTableOptions;
  readonly session: DuckDBSession;
  readonly target: TableTarget;
  /** End it. */
  readonly signals: AbortSignals;
  /** Aborts once it needs no file any more. */
  readonly stop: AbortSignal;
}
