import { Injector } from '@angular/core';
import { isSqlQuery, sql, sqlIdentifier, toSqlQuery } from '../../core/sql/sql';
import { throwIfAborted } from '../../core/tasks/tasks';
import { SqlQuery } from '../../core/sql/types';
import {
  isCsv,
  readCsv,
  readTelling,
  tellRejectedRows,
} from '../../database/csv/csv';
import { CsvOptions, RejectedRows } from '../../database/csv/types';
import { DuckDB, run } from '../../database/duckdb/duckdb';
import { SqlQueryError, reasonOf } from '../../database/errors/errors';
import { TABLE_READERS } from '../../database/files/constants';
import { formatIn, tableReader } from '../../database/files/files';
import { rowsToCsv } from '../../database/row-csv/row-csv';
import { DuckDBSession } from '../../database/session/types';
import { BROWSER_FILEREADER, MAX_REASON, WRONG_VALUE } from './constants';
import { TableResourceData, TableResourceOptions } from './types';

/**
 * A table or view that only the connection of this page has, under a name of its own. It is made
 * once and dropped once, each when it is its turn among the queries.
 */
export class TemporaryTable {
  readonly #duckdb: DuckDB;
  readonly #data: TableResourceData;
  readonly #options: TableResourceOptions;
  /** DuckDB knows the file by it too. */
  readonly #name = `ngx-duckkit-${Math.random().toString(36).slice(2)}`;
  readonly #injector: Injector;
  readonly #kind: 'TABLE' | 'VIEW';
  readonly #dropped = new AbortController();
  /** Where DuckDB was asked for it. */
  #session: DuckDBSession | undefined;
  #made = false;

  constructor(
    duckdb: DuckDB,
    data: TableResourceData,
    options: TableResourceOptions,
    injector: Injector,
  ) {
    this.#duckdb = duckdb;
    this.#data = data;
    this.#options = options;
    this.#injector = injector;
    this.#kind = options.view ? 'VIEW' : 'TABLE';
  }

  /** Whether it was there, and went with the worker that had it. */
  get lost(): boolean {
    return this.#made && this.#session?.failure?.aborted === true;
  }

  /** Makes it, and gives its name in quotes. */
  async create(): Promise<SqlQuery> {
    const data = this.#data;
    const file = isSqlQuery(data) || isRows(data) ? undefined : data;
    const query = this.#query(this.#options.csv);
    const name = sqlIdentifier(this.#name);
    const prefix = `CREATE TEMP ${this.#kind} ${name.text} AS `;
    const { signal } = this.#dropped;
    let rejected: RejectedRows | undefined;

    // All in one task, which runs again on the next database when the tab that runs this one closes.
    await this.#duckdb.withSession(query, signal, (session, _, watch) => {
      const { db, connection, queue, failure, destroyed } = session;
      this.#session = session;
      return queue.run(async () => {
        if (file)
          await db.registerFileHandle(
            this.#name,
            file,
            BROWSER_FILEREADER,
            true,
          );
        // Written only now, so that rows which others replaced meanwhile cost nothing.
        const rowsQuery = isRows(data)
          ? await this.#register(data, session)
          : undefined;
        try {
          throwIfAborted([signal, failure, destroyed]);
          const read = async (csv?: CsvOptions) => {
            // Only of a file does it differ from the one above.
            const rows = rowsQuery ?? this.#query(csv);
            // By the tag, which keeps where the values are.
            const create = sql`${toSqlQuery(prefix)}${rows}`;
            const ends = [failure, destroyed];
            const running = run(connection, create, ends, watch).catch(
              (cause: unknown) => {
                const error = new SqlQueryError(rows, cause, prefix);
                throw rowsQuery ? rowsError(error) : error;
              },
            );
            watch?.follow(running, this.#options.debugName);
            await running;
            this.#made = true;
          };
          const plain = (text: string) => connection.query(text);
          ({ rejected } = await readTelling(this.#options, plain, read));
        } finally {
          // A view reads it for each query, unless drop() already fired.
          if (
            (file || rowsQuery) &&
            !(this.#made && this.#kind === 'VIEW' && !signal.aborted)
          )
            await db.dropFile(this.#name).catch(() => undefined);
        }
      }, [signal, failure, destroyed]);
    });
    tellRejectedRows(this.#options, rejected, this.#injector, [signal]);
    return name;
  }

  /**
   * Drops it after the queries that were called before this. One that DuckDB has not begun to make
   * is never made. DuckDB does not start for this: a new worker does not have it.
   */
  async drop(): Promise<void> {
    this.#dropped.abort();
    const session = this.#session;
    if (!session || session.failure?.aborted) return;

    const { db, connection, queue, failure, destroyed } = session;
    const drop = `DROP ${this.#kind} ${sqlIdentifier(this.#name).text}`;
    try {
      // The way that queries go, to be in line behind them.
      await this.#duckdb.withSession(
        toSqlQuery(drop),
        undefined,
        (_, begun) => {
          // So that it does not go on to the next database.
          begun();
          return queue.run(
            async () => this.#made && connection.query(drop),
            [failure, destroyed],
          );
        },
      );
    } catch {
      // The connection is closed, and had it.
    }
    // Also when `DuckDB` was destroyed first: a database from `instantiate` goes on.
    if (this.#kind === 'VIEW' && !failure?.aborted && !db.isDetached())
      await db.dropFile(this.#name).catch(() => undefined);
  }

  /** Gives DuckDB the rows of the app as a file, and the query that reads them. */
  async #register(
    rows: readonly object[],
    { db }: DuckDBSession,
  ): Promise<SqlQuery> {
    let csv;
    try {
      csv = rowsToCsv(rows, this.#options.types);
    } catch (cause) {
      throw rowsError(cause);
    }
    await db.registerFileBuffer(this.#name, csv.data);
    return toSqlQuery(`FROM ${csv.reader(this.#name)}`);
  }

  /** The query whose rows it has, with the options for a file that is CSV. */
  #query(csv: CsvOptions | undefined): SqlQuery {
    const { format, view, onRejectedRows } = this.#options;
    if (isSqlQuery(this.#data)) {
      if (view && this.#data.params.length > 0)
        throw new TypeError(
          '[ngx-duckkit] tableResource() cannot make a view of a query with values: DuckDB does not keep them. Leave out `view`, and it makes a table.',
        );
      return this.#data;
    }
    if (isRows(this.#data)) {
      if (view)
        throw new TypeError(
          '[ngx-duckkit] tableResource() cannot make a view of rows: DuckDB has to copy them. Leave out `view`, and it makes a table.',
        );
      // For the log. What reads them is known once they are written.
      return toSqlQuery(`FROM ${sqlIdentifier(this.#name).text}`);
    }
    const { name, size } = this.#data;
    const problem = (text: string) =>
      new Error(`[ngx-duckkit] tableResource() cannot read "${name}": ${text}`);
    // DuckDB would make a table of it, with a column that nobody has written.
    if (size === 0) throw problem('the file is empty.');
    const known = format ?? formatIn(name);
    if (!known)
      throw problem(
        `its extension is none of ${Object.keys(TABLE_READERS).join(', ')}. Give the format with { format }.`,
      );
    // People may pick files of other kinds too.
    if (!csv || !isCsv(known))
      return toSqlQuery(`FROM ${tableReader(this.#name, known)}`);
    if (view && csv.ignore_errors && onRejectedRows)
      throw problem(
        'a view cannot tell which rows it leaves out, as each query reads the file again. Leave out `view`, and it makes a table.',
      );
    try {
      return sql`FROM ${readCsv(this.#name, csv)}`;
    } catch (cause) {
      throw problem(reasonOf(cause));
    }
  }
}

function isRows(data: TableResourceData): data is readonly object[] {
  return Array.isArray(data);
}

/**
 * Why there is no table of the rows. DuckDB says more, about a CSV file that the app knows nothing
 * of: that is in the `cause`.
 */
function rowsError(cause: unknown): Error {
  const message = reasonOf(cause);
  const [, column, problem = ''] = WRONG_VALUE.exec(message) ?? [];
  const reason = column
    ? `the column "${column}" has a value that does not fit. ${shorten(problem)}`
    : shorten(message);
  return new Error(
    `[ngx-duckkit] tableResource() cannot make a table of the rows: ${reason}`,
    { cause },
  );
}

/** A value in it can be of any length. */
function shorten(text: string): string {
  return text.length > MAX_REASON ? `${text.slice(0, MAX_REASON)}…` : text;
}
