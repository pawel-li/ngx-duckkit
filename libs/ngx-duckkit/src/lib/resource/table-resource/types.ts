import { Injector, Resource } from '@angular/core';
import { SqlQuery } from '../../core/sql/types';
import { CsvLoadOptions } from '../../database/csv/types';
import { DuckDBTableFormat } from '../../database/files/types';
import { SqlResourceContext } from '../sql-resource/types';

/** What {@link tableResource} can make a table of: a file, or the rows of a query. */
export type TableResourceData = File | SqlQuery;

/**
 * The source of a {@link tableResource}: a function that gives a file or a query. It runs again
 * when a signal it reads changes. For `undefined` or `null` there is no table, and the resource is
 * `idle`.
 */
export type TableResourceSource = (
  context: SqlResourceContext,
) => TableResourceData | null | undefined;

/**
 * Options for {@link tableResource}. `csv` is for the files that are CSV: people may pick others too,
 * and the source may give a query.
 */
export interface TableResourceOptions extends CsvLoadOptions {
  /**
   * Makes a view in place of a table. DuckDB then loads nothing at first, and each query reads the
   * parts of the file that it needs. This is for a large Parquet file: of CSV or JSON, each query
   * reads everything again. A view cannot be of a query with values. Defaults to `false`.
   */
  readonly view?: boolean;
  /** The format of the file. Needed only when the extension of its name does not give it. */
  readonly format?: DuckDBTableFormat;
  /** Injector to create the resource in. The table goes with it. Defaults to the current injection context. */
  readonly injector?: Injector;
  /** Name of the resource in Angular DevTools, where it defaults to `tableResource`, and in the `log` of `provideDuckDB()`. */
  readonly debugName?: string;
}

/**
 * What {@link tableResource} gives: Angular's read-only `Resource`, whose value is the name of the
 * table, for the `sql` tag.
 */
export interface TableResourceRef<
  T extends SqlQuery | undefined = SqlQuery | undefined,
> extends Resource<T> {
  hasValue(
    this: T extends undefined ? this : never,
  ): this is TableResourceRef<Exclude<T, undefined>>;
  hasValue(): boolean;
  /**
   * Makes the table again, for example after an error, or when the tables that its query reads have
   * changed. Says whether it does: not while the resource is `idle` or `loading`.
   */
  reload(): boolean;
}

/** What the source of a {@link tableResource} asks for. A new object asks for a new table. */
export interface TableRequest {
  readonly data: TableResourceData;
  /** What else calls for a new table when it changes: the versions of the tables it names, and `reload()`. */
  readonly versions: string;
}
