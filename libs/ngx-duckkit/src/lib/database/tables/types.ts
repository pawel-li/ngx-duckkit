import { AbortSignals } from '../../core/tasks/types';
import { TableSchema, TableTarget } from '../catalog/types';
import { CsvLoadOptions, CsvOptions } from '../csv/types';
import { DuckDBTableFile } from '../files/types';
import type { TableLoads } from '../loads/loads';

/** What a {@link DuckDBTableLoader} receives. */
export interface DuckDBTableContext {
  /** Aborts when the file is no longer needed: another table failed, or the injector was destroyed. */
  readonly signal: AbortSignal;
  /**
   * Whether `DuckDB.refresh()` asks for the file, also when that call starts DuckDB: then get it
   * past any cache, as `fromHttp()` does.
   */
  readonly refresh: boolean;
}

/**
 * Gets the file for a table. It runs in an injection context, so it can call `inject()` before
 * its first `await`, and at the same time as the loaders of the other tables.
 */
export type DuckDBTableLoader = (
  context: DuckDBTableContext,
) => DuckDBTableFile | Promise<DuckDBTableFile>;

/**
 * Where a table comes from: the URL of a file that DuckDB downloads, whose extension gives the
 * format, or a function that gets the file, such as `fromHttp()`.
 */
export type DuckDBTableSource = string | DuckDBTableLoader;

/** What came of merging changes into a table. */
export interface MergedChanges {
  /** Whether a row of the table is different now. */
  readonly changed: boolean;
  /** The highest version among the changes. */
  readonly since: string | undefined;
}

/** How `DuckDB.refresh()` gets only what changed in a table: see `incremental()`. */
export interface DuckDBIncrementalRefresh {
  /** @internal The column that grows with every change of a row. */
  readonly version: string;
  /** @internal Where the rows come from that changed since the version `since`. */
  readonly changes: (since: string) => DuckDBTableSource;
  /**
   * @internal Creates a table by its quoted name from `file`, which goes after `FROM`. Gives the
   * highest version in it.
   */
  create(
    table: string,
    file: string,
    target: TableTarget,
    onReplaced?: () => void,
  ): Promise<string | undefined>;
  /**
   * @internal Merges rows that changed into a table. Gives `undefined`, and leaves the table alone,
   * when it has to be loaded again as a whole. `csv` is for changes in a CSV file.
   */
  merge(
    name: string,
    file: DuckDBTableFile,
    target: TableTarget,
    signals: AbortSignals,
    csv?: CsvOptions,
  ): Promise<MergedChanges | undefined>;
}

/** A table with more than its source: see {@link DuckDBTables}. */
export interface DuckDBTableOptions extends CsvLoadOptions {
  readonly source: DuckDBTableSource;
  /**
   * For a table that `storage` keeps: how old it may be when DuckDB starts, in milliseconds. An
   * older one is refreshed at once, while queries go on with the rows that are there. When that
   * fails, the error goes to Angular's `ErrorHandler`. Offline, it waits for a connection.
   */
  readonly maxAge?: number | undefined;
  /**
   * Has `DuckDB.refresh()` get only the rows that changed, and merge them into the table: give it
   * `incremental()`.
   */
  readonly incremental?: DuckDBIncrementalRefresh | undefined;
}

/** The tables to load, by name. */
export type DuckDBTables = Readonly<
  Record<string, DuckDBTableSource | DuckDBTableOptions>
>;

/** What is known of `tables` once they are there. */
export interface StartedTables {
  /** Where they are, if there are any. */
  readonly schema?: TableSchema | undefined;
  readonly loads: TableLoads;
  /** The names of those from an earlier visit that are older than their `maxAge`. */
  readonly old: readonly string[];
  /** The one that this start got past any cache, as `refresh()` asked for it, if it loaded it. */
  readonly refreshed?: string | undefined;
}
