import { Injector } from '@angular/core';
import { AbortSignals } from '../../core/tasks/types';
import { TableTarget } from '../catalog/types';
import type { DuckDBSession } from '../session/types';
import { DuckDBTableOptions, DuckDBTables } from '../tables/types';
import type { DatabaseTabs } from '../tabs/tabs';

/** Options for {@link DuckDB.refresh}. */
export interface RefreshOptions {
  /**
   * Loads the whole table also when it is `incremental`: for columns that are new on the server,
   * for rows that are gone from it without a mark, and to drop what people changed in the table.
   */
  readonly full?: boolean | undefined;
}

/** What refreshing needs of `DuckDB`. */
export interface RefreshHost {
  readonly tables: DuckDBTables;
  readonly injector: Injector;
  /** Aborts when the injector is destroyed. */
  readonly destroyed: AbortSignal;
  /**
   * Starts DuckDB, if it has not started yet. `refreshed` is whether that has just loaded the
   * table, with the newest rows, so that there is no need to load it again.
   */
  readonly start: (
    table: string,
  ) => Promise<{ session: DuckDBSession; refreshed: boolean }>;
  /**
   * Says that tables may change. What it gives says whether they have, and then has what shows
   * them follow. Only its first call counts.
   */
  readonly begin: (tables: readonly string[]) => (changed: boolean) => void;
  /** Those that share the database, of which one at a time refreshes a table. */
  readonly tabs?: DatabaseTabs | undefined;
  /** Called when a refresh of `table` starts (`true`) and settles (`false`). */
  readonly onRefresh?:
    | ((table: string, refreshing: boolean) => void)
    | undefined;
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
