import { isSqlQuery, sql, sqlIdentifier, toSqlQuery } from '../../core/sql/sql';
import { SqlQuery } from '../../core/sql/types';
import { DuckDB, run } from '../../database/duckdb/duckdb';
import { SqlQueryError } from '../../database/errors/errors';
import { TABLE_READERS } from '../../database/files/constants';
import { formatIn, tableReader } from '../../database/files/files';
import { DuckDBSession } from '../../database/session/types';
import { BROWSER_FILEREADER } from './constants';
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
  readonly #kind: 'TABLE' | 'VIEW';
  readonly #dropped = new AbortController();
  /** Where DuckDB was asked for it. */
  #session: DuckDBSession | undefined;
  #made = false;

  constructor(
    duckdb: DuckDB,
    data: TableResourceData,
    options: TableResourceOptions,
  ) {
    this.#duckdb = duckdb;
    this.#data = data;
    this.#options = options;
    this.#kind = options.view ? 'VIEW' : 'TABLE';
  }

  /** Whether it was there, and went with the worker that had it. */
  get lost(): boolean {
    return this.#made && this.#session?.failure?.aborted === true;
  }

  /** Makes it, and gives its name in quotes. */
  async create(): Promise<SqlQuery> {
    const file = isSqlQuery(this.#data) ? undefined : this.#data;
    const query = this.#query();
    const name = sqlIdentifier(this.#name);
    const prefix = `CREATE TEMP ${this.#kind} ${name.text} AS `;
    const { signal } = this.#dropped;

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
        try {
          // By the tag, which keeps where the values are.
          const create = sql`${toSqlQuery(prefix)}${query}`;
          const ends = [failure, destroyed];
          const running = run(connection, create, ends, watch).catch(
            (cause: unknown) => {
              throw new SqlQueryError(query, cause, prefix);
            },
          );
          watch?.follow(running, this.#options.debugName);
          await running;
          this.#made = true;
        } finally {
          // A view reads it for each query.
          if (file && !(this.#made && this.#kind === 'VIEW'))
            await db.dropFile(this.#name).catch(() => undefined);
        }
      }, [signal, failure, destroyed]);
    });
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

  /** The query whose rows it has. */
  #query(): SqlQuery {
    const { format, view } = this.#options;
    if (isSqlQuery(this.#data)) {
      if (view && this.#data.params.length > 0)
        throw new TypeError(
          '[ngx-duckkit] tableResource() cannot make a view of a query with values: DuckDB does not keep them. Leave out `view`, and it makes a table.',
        );
      return this.#data;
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
    return toSqlQuery(`FROM ${tableReader(this.#name, known)}`);
  }
}
