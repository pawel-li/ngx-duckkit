import {
  DestroyRef,
  EnvironmentProviders,
  ErrorHandler,
  Injectable,
  Injector,
  NgZone,
  WritableSignal,
  inject,
  makeEnvironmentProviders,
  runInInjectionContext,
  signal,
  untracked,
} from '@angular/core';
import type { AsyncDuckDB, AsyncDuckDBConnection } from '@duckdb/duckdb-wasm';
import { DUCKKIT_ERROR_CODE } from '../../core/errors/constants';
import {
  DuckkitError,
  isDuckkitError,
  isTabClosed,
  messageOf,
} from '../../core/errors/errors';
import { SqlResultError } from '../../core/rows/errors';
import { tableToColumns, tableToRows } from '../../core/rows/rows';
import { ArrowTable, SqlRow } from '../../core/rows/types';
import { sqlIdentifier, toSqlQuery } from '../../core/sql/sql';
import { SqlParam, SqlQuery, SqlQueryInit } from '../../core/sql/types';
import { TaskQueue, abortable, throwIfAborted } from '../../core/tasks/tasks';
import { AbortSignals } from '../../core/tasks/types';
import { SqlQueryError, toStartError } from '../errors/errors';
import { WORKER_FAILURES } from '../instantiate/constants';
import { instantiateDuckDB } from '../instantiate/instantiate';
import { DuckDBInitContext } from '../instantiate/types';
import { TableRefresher } from '../refresh/refresh';
import { RefreshOptions } from '../refresh/types';
import { DuckDBSession } from '../session/types';
import { startTables } from '../tables/tables';
import { StartedTables } from '../tables/types';
import type { SharedChanges } from '../tabs/shared-changes';
import { COPY_PREFIX } from '../to-file/constants';
import { writableFormat, writeFile } from '../to-file/to-file';
import {
  BEGIN,
  CHANGE,
  DUCKDB_OPTIONS,
  ENUM,
  MAY_HAVE_BEGUN,
  PLAIN_SET,
  READ,
  SEVERAL,
  WRITE,
} from './constants';
import {
  DuckDBOptions,
  DuckDBStatus,
  QueryOptions,
  SeparateConnection,
} from './types';

/**
 * Configures the DuckDB database for an application, or for one route and its children.
 *
 * Each `provideDuckDB()` creates its own database, which starts on the first query and is
 * shut down when its injector is destroyed. It is required: injecting `DuckDB` where no
 * `provideDuckDB()` is in scope throws, rather than quietly starting a second, empty database.
 *
 * @example
 * ```ts
 * bootstrapApplication(App, {
 *   providers: [
 *     provideDuckDB({
 *       tables: { trips: 'https://example.com/trips.parquet' },
 *     }),
 *   ],
 * });
 * ```
 */
export function provideDuckDB(
  options: DuckDBOptions = {},
): EnvironmentProviders {
  return makeEnvironmentProviders([
    { provide: DUCKDB_OPTIONS, useValue: options },
    DuckDB,
  ]);
}

/**
 * An in-browser DuckDB database, running in a Web Worker.
 *
 * DuckDB starts lazily, on the first query. All queries share one connection and run one at a
 * time. When the worker fails, the queries waiting for it reject and the next one starts DuckDB
 * again, `tables` and `init` included. So it does when the tabs of the app share the database, and
 * the one that ran it closes; there, only a write that was under way rejects.
 *
 * With Zone.js, it starts DuckDB and runs queries outside Angular's zone, so that the messages of
 * the worker do not run change detection. `init`, table loaders and `changes` run inside it.
 */
@Injectable({
  providedIn: 'root',
  // Reached only when no provideDuckDB() is in scope.
  useFactory: missingProvider,
})
export class DuckDB {
  readonly #options: DuckDBOptions =
    inject(DUCKDB_OPTIONS, { optional: true }) ?? {};
  /** Those that share the database, if they do. */
  readonly #tabs = this.#options.instantiate
    ? undefined
    : this.#options.storage?.tabs;
  readonly #injector = inject(Injector);
  /**
   * Where Zone.js checks for changes after each event of what was created inside it, as each
   * message of the worker. A promise made outside still resumes its caller inside.
   */
  readonly #zone = inject(NgZone);
  readonly #status = signal<DuckDBStatus>('idle');
  readonly #error = signal<DuckkitError | undefined>(undefined);
  /** Aborts when the injector is destroyed, which ends every query. */
  readonly #destroyed = new AbortController();
  #started: Promise<DuckDBSession> | undefined;
  /** How often each table changed, by its name in lower case, as DuckDB compares names. */
  readonly #versions = new Map<string, WritableSignal<number>>();
  /** Tells the other tabs of changes, and hears of theirs, from the first start on. */
  #changes: SharedChanges | undefined;
  readonly #refresher = new TableRefresher({
    tables: this.#options.tables ?? {},
    injector: this.#injector,
    destroyed: this.#destroyed.signal,
    start: () => this.#start(),
    begin: (tables) => this.#begin(tables),
    tabs: this.#tabs,
  });

  /** `idle` until the first query, `loading` while DuckDB downloads, `tables` load and `init` runs, then `ready` or `error`. A worker that fails later gives `error` too. */
  readonly status = this.#status.asReadonly();
  /**
   * While `status` is `error`, why: a `DuckDBStartError` when starting failed, or a
   * `DuckkitError` with the code `worker-failed` when the worker failed after that. The next
   * query tries again.
   */
  readonly error = this.#error.asReadonly();

  constructor() {
    inject(DestroyRef).onDestroy(() => {
      this.#destroyed.abort(
        new DuckkitError(
          DUCKKIT_ERROR_CODE.DESTROYED,
          '[ngx-duckkit] DuckDB was used after its injector was destroyed.',
        ),
      );
      this.#changes?.close();
      // A start still under way sees the signal, and cleans up after itself.
      this.#started
        ?.then(({ db, connection }) => this.#release(db, connection))
        .catch(() => undefined);
    });
  }

  /**
   * Runs a query and returns its rows as plain objects.
   *
   * Takes a query from the `sql` tag, whose values are sent as prepared-statement parameters.
   * Plain text does not compile, as values may be pasted into it: pass text you trust as a
   * whole through `toSqlQuery()`. The row
   * type is not checked; pass the rows to `parseRows()` to validate them, as `sqlResource()`
   * does with a schema.
   *
   * Rejects with a {@link SqlQueryError} when DuckDB rejects the query, a `SqlResultError`
   * when its result cannot be turned into rows, a `DuckDBStartError` when DuckDB did not
   * start, a `DuckkitError` when the worker fails (`worker-failed`), the injector is destroyed
   * (`destroyed`) or the tab that ran a shared database closed during a write (`tab-closed`), and
   * with the signal's reason once it aborts. The first two name the query.
   *
   * A query aborted before its turn never runs; one that DuckDB is running finishes in the
   * worker, and its result is dropped.
   *
   * For a query that writes, name the tables in `changes`, and the resources that show them follow.
   *
   * @example
   * ```ts
   * await duckdb.query(sql`DELETE FROM orders WHERE id = ${id}`, { changes: ['orders'] });
   * ```
   */
  async query<T = SqlRow>(
    input: SqlQueryInit,
    options: QueryOptions = {},
  ): Promise<T[]> {
    const { signal, changes = [] } = options;
    const query = toSqlQuery(input);
    signal?.throwIfAborted();

    const table = await this.#zone.runOutsideAngular(() =>
      this.#use(query, signal, (session, begun) => {
        const { connection, queue, failure } = session;
        const signals = [signal, failure, this.#destroyed.signal];
        return queue.run(async () => {
          begun();
          // In the queue, as a write goes on, and changes the tables, also when `signal` aborts.
          const end = this.#begin(changes);
          try {
            // DuckDB-WASM leaves it open when the worker fails.
            const result = await abortable(run(connection, query, signals), [
              failure,
            ]);
            end(true);
            return result;
          } catch (cause) {
            // DuckDB keeps what the statements before the one that failed wrote, and may have done
            // this one before it ended.
            end(SEVERAL.test(query.text) || failure?.aborted === true);
            throw new SqlQueryError(query, cause);
          }
        }, signals);
      }),
    );
    return this.#toRows<T>([table], query);
  }

  /**
   * Runs a query and gives its rows as a file, for people to save or to send to a server. The
   * extension of `name` gives the format: `csv`, `tsv`, `parquet`, `json`, `jsonl` or `ndjson`.
   *
   * DuckDB writes the file itself, in the worker. So the rows never become objects on the main
   * thread, and any column type will do. The whole file is in memory. It rejects as `query()` does.
   *
   * @example
   * ```ts
   * const file = await duckdb.toFile(sql`SELECT * FROM orders WHERE region = ${region}`, 'orders.csv');
   * ```
   */
  async toFile(
    input: SqlQueryInit,
    name: string,
    { signal }: Pick<QueryOptions, 'signal'> = {},
  ): Promise<File> {
    const query = toSqlQuery(input);
    // Before DuckDB starts for nothing.
    writableFormat(name);
    signal?.throwIfAborted();

    return this.#zone.runOutsideAngular(() =>
      this.#use(query, signal, (session, begun) => {
        const { db, connection, queue, failure } = session;
        const signals = [signal, failure, this.#destroyed.signal];
        return queue.run(() => {
          begun();
          return writeFile(db, query, name, (copy) =>
            run(connection, copy, signals).catch((cause: unknown) => {
              throw new SqlQueryError(query, cause, COPY_PREFIX);
            }),
          );
        }, signals);
      }),
    );
  }

  /**
   * Runs `task` on the started database. When another tab ran that, and closes, `task` runs again
   * on the next one: if it had not `begun`, or if the query only reads, and then once.
   */
  async #use<T>(
    { text }: SqlQuery,
    signal: AbortSignal | undefined,
    task: (session: DuckDBSession, begun: () => void) => Promise<T>,
  ): Promise<T> {
    for (let runs = 0; ; ) {
      const before = runs;
      const session = await abortable(this.#start(), [signal]);
      try {
        return await task(session, () => void runs++);
      } catch (error) {
        const reason = session.failure?.reason;
        if (error !== reason || !isTabClosed(reason)) throw error;
        if (runs > before && (runs > 1 || !onlyReads(text))) throw error;
      }
    }
  }

  /**
   * Gets one of the `tables` of `provideDuckDB()` again from its source, and replaces it. One with
   * `incremental()` gets only the rows that changed, and merges them in. Each `sqlResource()` that
   * names the table with `table()` then runs its query again, if anything is different.
   *
   * Queries run on the old rows while the file downloads, and wait only while DuckDB changes the
   * table. The browser asks the server for the file, also when its cache has a copy. When two
   * refreshes of a table overlap, the one called last wins. Tables that `init` made from it are not
   * updated. When tabs share the database, one at a time refreshes a table, and all follow.
   *
   * Rejects with a `DuckkitError`: `unknown-table` for a name that is not in `tables`, or
   * `refresh-failed`, and then the table keeps its rows. Otherwise it rejects as `query()` does
   * when DuckDB does not start, the worker fails or the injector is destroyed.
   */
  refresh(table: string, options: RefreshOptions = {}): Promise<void> {
    return this.#zone.runOutsideAngular(() =>
      this.#refresher.refresh(table, options),
    );
  }

  /** Refreshes a table from an earlier visit, once the browser is online. */
  async #refreshOld(table: string, signals: AbortSignals): Promise<void> {
    try {
      if (!navigator.onLine) {
        const online = new Promise((resolve) =>
          addEventListener('online', resolve, { once: true }),
        );
        await abortable(online, signals);
      }
      await this.#refresher.refresh(table, { ifOld: true });
    } catch (error) {
      // Nobody waits for it. That the worker failed is in `error()`.
      if (
        isDuckkitError(error) &&
        error.code === DUCKKIT_ERROR_CODE.REFRESH_FAILED
      )
        this.#zone.run(() =>
          this.#injector.get(ErrorHandler).handleError(error),
        );
    }
  }

  /**
   * How often `refresh()`, or a query with `changes`, has changed a table: a signal read, so what
   * reads it follows the table.
   *
   * @internal For `sqlResource()`; it may change in any release.
   */
  tableVersion(table: string): number {
    return this.#version(table)();
  }

  /**
   * Says that a query is about to change tables. What it gives says whether it has, and then has
   * the resources that show them follow, in all tabs. Only its first call counts.
   */
  #begin(tables: readonly string[]): (changed: boolean) => void {
    let told = tables.length === 0;
    const tell = told ? undefined : this.#changes?.begin(tables);
    return (changed) => {
      if (told) return;
      told = true;
      if (changed) this.#changed(tables);
      tell?.(changed);
    };
  }

  #changed(tables: Iterable<string>): void {
    for (const table of tables)
      this.#version(table).update((version) => version + 1);
  }

  #version(table: string): WritableSignal<number> {
    const name = table.toLowerCase();
    let version = this.#versions.get(name);
    if (!version) this.#versions.set(name, (version = signal(0)));
    return version;
  }

  /**
   * A connection apart from the app's, for SQL that a person writes: its transactions, `USE`,
   * `SET` and temporary tables are its own, and the app's queries run in between the steps of a
   * long one. It starts with the settings of the app's connection. A setting that DuckDB has only
   * once, such as `threads`, still changes for all.
   *
   * @internal For the ngx-duckkit packages; it may change in any release.
   */
  separateConnection(): SeparateConnection {
    const destroyed = this.#destroyed.signal;
    let current:
      | {
          readonly session: DuckDBSession;
          readonly opened: Promise<AsyncDuckDBConnection>;
          readonly queue: TaskQueue;
          /** Once it is open. */
          connection?: AsyncDuckDBConnection;
        }
      | undefined;

    /** Gives the connection on a session: a new one after the last ended, or did not open. */
    const connect = (session: DuckDBSession) => {
      const last = current;
      if (last?.session === session) return last;
      const opened = connectLike(session);
      const next: NonNullable<typeof current> = {
        session,
        opened,
        queue: new TaskQueue(),
      };
      current = next;
      opened.then(
        (connection) => (next.connection = connection),
        () => {
          if (current === next) current = undefined;
        },
      );
      if (last?.connection && MAY_HAVE_BEGUN.has(last.connection)) {
        // What comes next would be saved at once, instead of with the COMMIT.
        const reason: DuckkitError = last.session.failure?.reason;
        throw new DuckkitError(
          reason.code,
          '[ngx-duckkit] DuckDB has started again since the last statement. A transaction that was open is gone, with all that it changed: begin it again.',
          { cause: reason },
        );
      }
      return next;
    };

    const close = () => {
      const closing = current;
      current = undefined;
      // After what it still runs.
      closing?.queue
        .run(async () => (await closing.opened).close(), [])
        .catch(() => undefined);
    };
    // When DuckDB is ours, its worker ends, and the connection with it.
    if (this.#options.instantiate) destroyed.addEventListener('abort', close);

    return {
      query: async (input, { signal } = {}) => {
        const query = toSqlQuery(input);
        signal?.throwIfAborted();
        const batches = await this.#use(
          query,
          signal,
          async (session, begun) => {
            const { opened, queue } = connect(session);
            // One at a time: the next waits until DuckDB has stopped one that is aborted.
            return queue.run(async () => {
              const connection = await opened;
              begun();
              return runApart(connection, query, signal).catch(
                (cause: unknown) => {
                  throw new SqlQueryError(query, cause);
                },
              );
            }, [signal, session.failure, destroyed]);
          },
        );
        return {
          rows: this.#toRows(batches, query),
          // Each batch has the same ones.
          columns: tableToColumns(batches[0], this.#options.bigint),
        };
      },
      close: () => {
        destroyed.removeEventListener('abort', close);
        if (!destroyed.aborted) close();
      },
    };
  }

  #toRows<T>(tables: readonly ArrowTable[], query: SqlQuery): T[] {
    try {
      return tables.flatMap((table) =>
        tableToRows(table, this.#options.bigint),
      ) as T[];
    } catch (error) {
      // tableToRows() does not know the query; name it, as SqlQueryError does.
      if (!(error instanceof SqlResultError)) throw error;
      throw new SqlResultError(error.code, error.columns, error.message, {
        query,
        cause: error.cause,
      });
    }
  }

  /**
   * The DuckDB-WASM database, started if it was not yet: to register files, insert Arrow
   * tables or anything else the DuckDB-WASM API offers. Call it early to warm DuckDB up.
   */
  database(): Promise<AsyncDuckDB> {
    return this.#start().then(({ db }) => db);
  }

  /**
   * The connection queries run on, started if it was not yet. DuckDB reports its errors as JSON
   * (`errors_as_json`), which `query()` reads into a {@link SqlQueryError}.
   */
  connection(): Promise<AsyncDuckDBConnection> {
    return this.#start().then(({ connection }) => connection);
  }

  #start(): Promise<DuckDBSession> {
    const destroyed = this.#destroyed.signal;
    if (destroyed.aborted) return Promise.reject(destroyed.reason);
    if (!this.#started) {
      // The first query may come from a computed(), which must not write signals, nor depend on
      // those that starting reads.
      // Outside, so that the worker and its listeners are created there.
      const started = this.#zone.runOutsideAngular(() =>
        untracked(() => this.#boot()),
      );
      this.#started = started;
      // Forget a failed start, so that the next query tries again. This runs after #boot() has
      // returned its promise, even when the start failed before its first `await`.
      started.catch(() => {
        if (this.#started === started) this.#started = undefined;
      });
    }
    return abortable(this.#started, [destroyed]);
  }

  async #boot(): Promise<DuckDBSession> {
    this.#status.set('loading');
    this.#error.set(undefined);
    const destroyed = this.#destroyed.signal;
    for (;;) {
      try {
        return await this.#open();
      } catch (cause) {
        // The tab that ran it closed meanwhile, which says nothing about the next one.
        if (isTabClosed(cause) && !destroyed.aborted) continue;
        const error = toStartError(cause);
        if (!destroyed.aborted) this.#fail(error);
        throw error;
      }
    }
  }

  async #open(): Promise<DuckDBSession> {
    const destroyed = this.#destroyed.signal;
    let db: AsyncDuckDB | undefined;
    let connecting: Promise<AsyncDuckDBConnection> | undefined;
    try {
      db = await (this.#options.instantiate?.() ??
        instantiateDuckDB(this.#options));
      const failure = WORKER_FAILURES.get(db);
      const signals = [failure, destroyed];
      throwIfAborted(signals);
      // Before anything is read that another tab may change.
      this.#changes ??= this.#tabs?.changes((tables) =>
        this.#changed(tables ?? this.#versions.keys()),
      );

      connecting = db.connect();
      const connection = await abortable(connecting, signals);
      const context: DuckDBInitContext = { db, connection };
      const prepare = () => this.#prepare(context, signals);
      const started = await (this.#tabs
        ? this.#tabs.alone('start', prepare, signals)
        : prepare());
      // For SqlQueryError's position and suggestions. Set after init, whose errors stay text.
      // A DuckDB without the setting keeps reporting text, which SqlQueryError also reads.
      await abortable(
        connection.query('SET errors_as_json = true').catch(() => undefined),
        signals,
      );
      throwIfAborted(signals);

      // Before any query listens, so that a query started as another rejects gets a new worker.
      failure?.addEventListener('abort', () => {
        this.#started = undefined;
        if (!isTabClosed(failure.reason)) return this.#fail(failure.reason);
        // Nothing is wrong. The tab that people look at runs DuckDB next, rather than one in the
        // background, which the browser may slow down.
        if (document.visibilityState === 'visible')
          this.#start().catch(() => undefined);
      });
      this.#status.set('ready');
      for (const table of started.old) void this.#refreshOld(table, signals);
      return { ...context, ...started, queue: new TaskQueue(), failure };
    } catch (error) {
      if (db) await this.#release(db, connecting);
      throw error;
    }
  }

  /** Creates `tables` and runs `init`. */
  async #prepare(
    context: DuckDBInitContext,
    signals: AbortSignals,
  ): Promise<StartedTables> {
    const { tables = {}, init, storage, instantiate } = this.#options;
    const started = await startTables(
      tables,
      context,
      this.#injector,
      signals,
      storage !== undefined && !instantiate,
    );
    if (init) {
      const done = this.#zone.run(() =>
        runInInjectionContext(this.#injector, () => init(context)),
      );
      await abortable(Promise.resolve(done), signals);
    }
    return started;
  }

  #fail(error: DuckkitError): void {
    this.#status.set('error');
    this.#error.set(error);
  }

  /** Shuts the database down if we started it; one from `instantiate` only loses our connection. */
  async #release(
    db: AsyncDuckDB,
    connection:
      | AsyncDuckDBConnection
      | Promise<AsyncDuckDBConnection>
      | undefined,
  ): Promise<void> {
    if (!this.#options.instantiate) {
      await db.terminate().catch(() => undefined);
      return;
    }
    // Not awaited: a worker that is busy, or has failed, may answer late or never.
    Promise.resolve(connection)
      .then((opened) => opened?.close())
      .catch(() => undefined);
  }
}

/** The factory `DuckDB` falls back to where no {@link provideDuckDB} is in scope. */
function missingProvider(): never {
  throw new DuckkitError(
    DUCKKIT_ERROR_CODE.NO_PROVIDER,
    '[ngx-duckkit] No DuckDB database here. Add provideDuckDB() to the application providers, or to the providers of the route that uses it.',
  );
}

async function run(
  connection: AsyncDuckDBConnection,
  query: SqlQuery,
  signals: AbortSignals,
): Promise<ArrowTable> {
  if (query.params.length === 0) return connection.query(query.text);

  const statement = await connection.prepare(query.text);
  try {
    throwIfAborted(signals);
    return await statement.query(...query.params.map(toParam));
  } finally {
    // A statement that does not close must not hide the result, or the query's own error.
    await statement.close().catch(() => undefined);
  }
}

/** Whether it does no harm to run a query twice. */
function onlyReads(text: string): boolean {
  return READ.test(text) && !SEVERAL.test(text) && !CHANGE.test(text);
}

async function inTransaction(
  connection: AsyncDuckDBConnection,
): Promise<boolean> {
  if (!MAY_HAVE_BEGUN.has(connection)) return false;
  // Outside a transaction, each query has one of its own.
  const id = async () =>
    tableToRows(await connection.query('SELECT txid_current() AS id'))[0]['id'];
  try {
    if ((await id()) === (await id())) return true;
  } catch {
    // Only a transaction that failed does not answer.
    return true;
  }
  MAY_HAVE_BEGUN.delete(connection);
  return false;
}

/**
 * Runs a query without parameters on a connection of its own, for that connection alone. Settles
 * only when DuckDB is done with it, also after `signal` aborts.
 */
async function runApart(
  connection: AsyncDuckDBConnection,
  { text }: SqlQuery,
  signal: AbortSignal | undefined,
): Promise<readonly ArrowTable[]> {
  if (await inTransaction(connection)) {
    // As it is: what follows tries things that may fail, and from DuckDB 2 on any error ends the
    // transaction, so that its COMMIT keeps nothing and does not say so.
    // Nor can it be stopped, once it runs.
    signal?.throwIfAborted();
    return [await connection.query(text)];
  }
  if (BEGIN.test(text)) MAY_HAVE_BEGUN.add(connection);
  const set = PLAIN_SET.exec(text)?.[0];
  if (set !== undefined) {
    // A plain SET changes some settings, such as `default_null_order`, for every connection.
    const session = `${set} SESSION${text.slice(set.length)}`;
    try {
      return [await connection.query(session)];
    } catch {
      // It has no value per connection, as `threads`, or it is wrong: then this says how.
    }
  } else {
    const streamed = await toStreamed(connection, text);
    try {
      if (streamed) return await stream(connection, streamed, signal);
    } catch (error) {
      // Streaming reports these in another shape. What does not parse has not run.
      const parsed = !messageOf(error).startsWith('{"exception_type":"Parser"');
      if (parsed && streamed === text) throw error;
    }
  }
  // Not what was just cancelled, nor what nobody waits for: this one cannot be stopped.
  signal?.throwIfAborted();
  return [await connection.query(text)];
}

/**
 * The text to stream for the result that `query()` gives, if there is one. DuckDB-WASM leaves out
 * the values of an ENUM when it streams, so those are read as text, which they become anyway.
 */
async function toStreamed(
  connection: AsyncDuckDBConnection,
  text: string,
): Promise<string | undefined> {
  if (WRITE.test(text)) return /\breturning\b/i.test(text) ? undefined : text;
  try {
    const columns = tableToRows(await connection.query(`DESCRIBE ${text}`)) as {
      column_name: string;
      column_type: string;
    }[];
    const enums = columns.filter((it) => it.column_type.includes('ENUM('));
    if (enums.length === 0) return text;
    // Not one inside a list or a struct, nor text that is no query, such as a table's name.
    if (!READ.test(text) || enums.some((it) => !ENUM.test(it.column_type)))
      return undefined;
    const casts = enums.map(({ column_name }) => {
      const { text: name } = sqlIdentifier(column_name);
      return `${name}::VARCHAR AS ${name}`;
    });
    return `SELECT * REPLACE (${casts.join(', ')}) FROM (${text}\n)`;
  } catch {
    return undefined;
  }
}

/**
 * Runs in short steps, between which the worker answers other connections, and stops the query
 * when `signal` aborts.
 */
async function stream(
  connection: AsyncDuckDBConnection,
  text: string,
  signal: AbortSignal | undefined,
): Promise<readonly ArrowTable[]> {
  signal?.throwIfAborted();
  const sending = connection.send(text);
  // Makes send() reject. Should it fail, the query goes on to its end, and this waits for it.
  const cancel = () => void connection.cancelSent().catch(() => undefined);
  signal?.addEventListener('abort', cancel);
  // Only until the result is there: after that there is nothing to cancel, only rows to leave.
  const reader = await sending.finally(() =>
    signal?.removeEventListener('abort', cancel),
  );
  const batches: ArrowTable[] = [];
  for await (const batch of reader) {
    signal?.throwIfAborted();
    batches.push(batch);
  }
  // The columns are known, and their names checked, also when there are no rows.
  return batches.length > 0
    ? batches
    : [{ numRows: 0, schema: reader.schema, getChildAt: () => null }];
}

/** Opens a connection with the settings of the app's, such as the time zone or `USE` in `init`. */
async function connectLike({
  db,
  connection,
}: DuckDBSession): Promise<AsyncDuckDBConnection> {
  const opened = await db.connect();
  const settings = async (of: AsyncDuckDBConnection) =>
    tableToRows(
      await of.query(`SELECT name, value FROM duckdb_settings()`),
    ) as { name: string; value: string | null }[];
  try {
    const theirs = new Map(
      (await settings(opened)).map(({ name, value }) => [name, value]),
    );
    for (const { name, value } of await settings(connection)) {
      if (value === null || value === theirs.get(name)) continue;
      // One that cannot be set is left as it is.
      await opened
        .query(`SET SESSION ${name} = '${value.replaceAll("'", "''")}'`)
        .catch(() => undefined);
    }
  } catch {
    // The app's connection cannot answer, as in a transaction that failed: go on without.
  }
  await opened.query('SET errors_as_json = true').catch(() => undefined);
  return opened;
}

/** DuckDB-WASM sends parameters as JSON, which has no `bigint`, `Date`, `undefined` or infinity. */
function toParam(value: SqlParam): string | number | boolean | null {
  if (value === undefined) return null;
  if (value instanceof Date) return value.toISOString();
  // As text, which DuckDB casts. JSON would make them NULL, which no row matches.
  if (value === Infinity || value === -Infinity) return String(value);
  if (typeof value === 'bigint') {
    const safe =
      value <= BigInt(Number.MAX_SAFE_INTEGER) &&
      value >= BigInt(Number.MIN_SAFE_INTEGER);
    return safe ? Number(value) : value.toString();
  }
  return value;
}
