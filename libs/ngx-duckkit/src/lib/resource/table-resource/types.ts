import { Injector, Resource } from '@angular/core';
import { SqlQuery } from '../../core/sql/types';
import { CsvLoadOptions } from '../../database/csv/types';
import { DuckDBTableFormat } from '../../database/files/types';
import { SqlResourceContext } from '../sql-resource/types';

/**
 * What {@link tableResource} can make a table of: a file, the rows of a query, or rows that the app
 * has, as objects.
 */
export type TableResourceData = File | SqlQuery | readonly object[];

/**
 * The source of a {@link tableResource}: a function that gives a file, a query or rows. It runs
 * again when a signal it reads changes. For `undefined` or `null` there is no table, and the resource is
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
  readonly view?: boolean | undefined;
  /** The format of the file. Needed only when the extension of its name does not give it. */
  readonly format?: DuckDBTableFormat | undefined;
  /**
   * For rows that the app has: the types in DuckDB of some columns, or of all, such as
   * `{ day: 'DATE' }`. The other types come from the values of all rows. Without any rows, these are
   * the columns. As `VARCHAR`, an object or a list becomes JSON text.
   */
  readonly types?: Readonly<Record<string, string>> | undefined;
  /** Injector to create the resource in. The table goes with it. Defaults to the current injection context. */
  readonly injector?: Injector | undefined;
  /** Name of the resource in Angular DevTools, where it defaults to `tableResource`, and in the `log` of `provideDuckDB()`. */
  readonly debugName?: string | undefined;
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
