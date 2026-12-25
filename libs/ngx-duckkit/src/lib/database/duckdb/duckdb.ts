import {
  DestroyRef,
  EnvironmentProviders,
  ErrorHandler,
  Injectable,
  Injector,
  NgZone,
  WritableSignal,
  computed,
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
} from '../../core/errors/errors';
import { DownloadProgress } from '../../core/progress/types';
import { SqlResultError } from '../../core/rows/errors';
import { tableToRows } from '../../core/rows/rows';
import { BigIntMode, SqlRow } from '../../core/rows/types';
import { isParser, parseRows } from '../../core/schema/schema';
import {
  SqlRowParser,
  SqlRowParserOptions,
  StandardSchemaV1,
} from '../../core/schema/types';
import { toSqlQuery } from '../../core/sql/sql';
import { toSentQuery } from '../../core/sql/sent-query';
import { SqlQuery, SqlQueryInit } from '../../core/sql/types';
import { TaskQueue, abortable, throwIfAborted } from '../../core/tasks/tasks';
import { AbortSignals } from '../../core/tasks/types';
import { foldCase } from '../catalog/catalog';
import { SqlQueryError, toStartError } from '../errors/errors';
import { WORKER_FAILURES } from '../instantiate/constants';
import { startDuckDB } from '../instantiate/instantiate';
import { DuckDBInitContext } from '../instantiate/types';
import { QueryWatch } from '../log/log';
import { QueryLog } from '../log/types';
import { TableRefresher } from '../refresh/refresh';
import { RefreshOptions } from '../refresh/types';
import { checkEngine } from '../session/session';
import { DuckDBSession } from '../session/types';
import { startTables } from '../tables/tables';
import { StartedTables } from '../tables/types';
import type { SharedChanges } from '../tabs/shared-changes';
import { COPY_PREFIX } from '../to-file/constants';
import { writableFormat, writeFile } from '../to-file/to-file';
import { CHANGE, DUCKDB_OPTIONS, READ, SEVERAL } from './constants';
import {
  DuckDBArrowTable,
  DuckDBOptions,
  DuckDBStatus,
  QueryOptions,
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
 * time. When the worker fails, or DuckDB breaks inside it, the queries waiting for it reject and the
 * next one starts DuckDB again, `tables` and `init` included. So it does when the tabs of the app share the database, and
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
  readonly #download = signal<DownloadProgress | undefined>(undefined);
  /** Whether anyone has read `download`. If not, a start does not ask the server for the total. */
  #downloadRead = false;
  /** Aborts when the injector is destroyed, which ends every query. */
  readonly #destroyed = new AbortController();
  #started: Promise<DuckDBSession> | undefined;
  /** How often each table changed, by its name in lower case, as DuckDB compares names. */
  readonly #versions = new Map<string, WritableSignal<number>>();
  /** How often anything changed. */
  readonly #schemaVersion = signal(0);
  /** Tells the other tabs of changes, and hears of theirs, from the first start on. */
  #changes: SharedChanges | undefined;
  readonly #refresher = new TableRefresher({
    tables: this.#options.tables ?? {},
    injector: this.#injector,
    destroyed: this.#destroyed.signal,
    start: () => this.#start(),
    begin: (tables) => this.beginChange(tables),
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
  /**
   * While DuckDB downloads, how far its `.wasm` file is, to show to people who wait. `loaded` goes
   * up to about 36 MB. `total` is `undefined` when the server compresses the file, as jsDelivr does.
   *
   * After the download it is `undefined` again, while DuckDB starts, `tables` load and `init` runs.
   * It stays so when the file comes from the browser's cache too fast to tell, when another tab
   * runs DuckDB (`opfs(…, { shared: true })`), and with your own `instantiate`.
   */
  readonly download = computed(() => {
    this.#downloadRead = true;
    return this.#download();
  });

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

  // Standard Schemas come before other parsers, as they do for sqlResource().
  /**
   * Runs a query and checks its rows with a schema: a Standard Schema, such as one from Zod,
   * Valibot or ArkType. The rows get the type of its output, as in `sqlResource()`.
   *
   * Rejects with a `SqlRowValidationError`, which names the query, for the first row that does not
   * match. DuckDB has run the query by then, so what it wrote stays. In all else it is as without a
   * schema.
   *
   * For a large result, `validate: 'first'` checks only the first row.
   *
   * @example
   * ```ts
   * const [order] = await duckdb.query(sql`SELECT * FROM orders WHERE id = ${id}`, OrderSchema);
   * ```
   */
  query<T>(
    input: SqlQueryInit,
    schema: StandardSchemaV1<unknown, T>,
    options?: QueryOptions & SqlRowParserOptions,
  ): Promise<T[]>;
  /**
   * Runs a query and gives each row to a function, or to an object with a `parse(row)` method. What
   * they return takes the place of the row, and what they throw is passed on.
   */
  query<T>(
    input: SqlQueryInit,
    parse: SqlRowParser<T>,
    options?: QueryOptions & SqlRowParserOptions,
  ): Promise<T[]>;
  /**
   * Runs a query and returns its rows as plain objects.
   *
   * It needs no injection context, so once you have `DuckDB` you can call it anywhere: after an
   * `await` in a resolver or a guard, in RxJS, in a method of a store.
   *
   * Takes a query from the `sql` tag, whose values are sent as prepared-statement parameters.
   * Plain text does not compile, as values may be pasted into it: pass text you trust as a
   * whole through `toSqlQuery()`. The row type is not checked, unless you pass a schema as the
   * second argument.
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
   * const [{ n }] = await duckdb.query<{ n: number }>(sql`SELECT count(*) AS n FROM orders`);
   * ```
   */
  query<T = SqlRow>(input: SqlQueryInit, options?: QueryOptions): Promise<T[]>;
  async query<T>(
    input: SqlQueryInit,
    parserOrOptions?: SqlRowParser<T> | QueryOptions,
    parserOptions?: QueryOptions & SqlRowParserOptions,
  ): Promise<T[]> {
    const [parser, options] = isParser<T>(parserOrOptions)
      ? [parserOrOptions, parserOptions]
      : [undefined, parserOrOptions];
    const query = toSqlQuery(input);
    const rows = await this.#runInTurn(query, tableToRows, options);
    if (!parser) return rows as T[];
    // Async checks may go on for long after DuckDB is done.
    return abortable(
      Promise.resolve(parseRows(rows, parser, query, parserOptions)),
      [options?.signal, this.#destroyed.signal],
    );
  }

  /**
   * Runs a query and gives the Apache Arrow table that DuckDB-WASM returns, without an object for each
   * row: for a chart or a grid that takes whole columns, or Arrow itself. In all else, it is as
   * `query()`, and any column type will do.
   *
   * `table.getChild('amount')?.toArray()` gives a column, for numbers as a typed array. The values are
   * as Arrow has them: a `DECIMAL` without its point, a `BIGINT` as a `bigint`, and something else
   * for a `NULL` in a typed array. So cast to `DOUBLE` in SQL, and leave out `NULL`. `tableToRows()`
   * makes the rows of `query()` from the table, and `tableToColumns()` says what is in it.
   *
   * @example
   * ```ts
   * const table = await duckdb.queryArrow(sql`SELECT amount::DOUBLE AS amount FROM orders`);
   * const amounts = table.getChild('amount')?.toArray(); // a Float64Array
   * ```
   */
  async queryArrow(
    input: SqlQueryInit,
    options?: QueryOptions,
  ): Promise<DuckDBArrowTable> {
    return this.#runInTurn(toSqlQuery(input), (table) => table, options);
  }

  /**
   * Runs SQL for what it does, and gives no rows: a write, a `CREATE TABLE`, or a script of several
   * statements. It takes its turn, aborts and rejects as `query()` does. As it leaves the result
   * alone, one that cannot become rows is no error.
   *
   * A script is not one transaction. When a statement fails, DuckDB keeps what those before it did,
   * and runs none after it. With a syntax error anywhere, it runs none at all. If the script had a
   * `BEGIN`, that stays open, and every later query of the app is in it: for all or nothing, use a
   * connection of your own, from `database()`.
   *
   * DuckDB takes values for one statement at a time. So a script with `${…}` rejects, and runs
   * nothing.
   *
   * @example
   * ```ts
   * await duckdb.exec(sql`DELETE FROM orders WHERE id = ${id}`, { changes: ['orders'] });
   * ```
   */
  async exec(input: SqlQueryInit, options?: QueryOptions): Promise<void> {
    await this.#runInTurn(toSqlQuery(input), () => undefined, options, false);
  }

  /**
   * Runs a query when it has its turn, tells of its `changes`, and gives what `read` makes of the
   * result. With `hasRows`, the app gets its rows, and the log their number.
   */
  #runInTurn<T>(
    query: SqlQuery,
    read: (table: DuckDBArrowTable, bigint?: BigIntMode) => T,
    { signal, changes = [], debugName }: QueryOptions = {},
    hasRows = true,
  ): Promise<T> {
    signal?.throwIfAborted();

    return this.withSession(query, signal, async (session, begun, watch) => {
      const { connection, queue, failure, bigint } = session;
      const signals = [signal, failure, this.#destroyed.signal];
      const table = await queue.run(async () => {
        begun();
        // In the queue, as a write goes on, and changes the tables, also when `signal` aborts.
        const end = this.beginChange(changes);
        const running = run(connection, query, signals, watch).catch(
          (cause: unknown) => {
            throw new SqlQueryError(query, cause);
          },
        );
        watch?.follow(running, debugName, hasRows);
        try {
          // DuckDB-WASM leaves it open when the worker fails.
          const result = await abortable(running, [failure]);
          end(true);
          return result;
        } catch (error) {
          // Before the next one gets to it.
          await checkEngine(session, error, [failure, this.#destroyed.signal]);
          // DuckDB keeps what the statements before the one that failed wrote, and may have done
          // this one before it ended.
          end(SEVERAL.test(query.text) || failure.aborted);
          throw error;
        }
      }, signals);
      return read(table, bigint);
    });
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

    return this.withSession(query, signal, (session, begun, watch) => {
      const { db, connection, queue, failure } = session;
      const signals = [signal, failure, this.#destroyed.signal];
      return queue.run(() => {
        begun();
        return writeFile(db, query, name, (copy) => {
          const running = run(connection, copy, signals, watch).catch(
            (cause: unknown) => {
              throw new SqlQueryError(query, cause, COPY_PREFIX);
            },
          );
          watch?.follow(running, undefined);
          return running;
        });
      }, signals);
    });
  }

  /**
   * Runs `task`, which runs `query`, on the started database. When another tab ran that, and
   * closes, `task` runs again on the next one: if it had not `begun`, or if the query only reads,
   * and then once. Rejects when the worker fails or the injector is destroyed, also when `task`
   * goes on. `signal` counts only until `task` starts. With a `log`, `task` gets a `watch`, for a
   * query that belongs there.
   *
   * @internal For the ngx-duckkit packages; it may change in any release.
   */
  withSession<T>(
    query: SqlQuery,
    signal: AbortSignal | undefined,
    task: (
      session: DuckDBSession,
      begun: () => void,
      watch: QueryWatch | undefined,
    ) => Promise<T>,
  ): Promise<T> {
    const called = this.#options.log ? performance.now() : 0;
    return this.#zone.runOutsideAngular(async () => {
      for (let runs = 0; ; ) {
        const before = runs;
        const session = await abortable(this.#start(), [signal]);
        const { failure } = session;
        const ends = [failure, this.#destroyed.signal];
        const watch = session.log && new QueryWatch(session.log, query, called);
        const run = async () => {
          try {
            return await task(session, () => void runs++, watch);
          } catch (error) {
            // Not for one that is cancelled, which would wait for the answer.
            await checkEngine(session, error, [signal, ...ends]);
            throw error;
          }
        };
        try {
          // DuckDB-WASM leaves its calls open when the worker ends.
          return await abortable(run(), ends);
        } catch (error) {
          // tableToRows() does not know the query; name it, as SqlQueryError does.
          if (error instanceof SqlResultError) {
            const { code, columns, message, cause } = error;
            throw new SqlResultError(code, columns, message, { query, cause });
          }
          const { reason } = failure;
          if (error !== reason || !isTabClosed(reason)) throw error;
          if (runs > before && (runs > 1 || !onlyReads(query.text)))
            throw error;
        }
      }
    });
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
   * How often anything in the database has changed, as far as `DuckDB` was told: which tables there
   * are, or what is in one. A signal read, for what lists the tables.
   *
   * @internal For the ngx-duckkit packages; it may change in any release.
   */
  schemaVersion(): number {
    return this.#schemaVersion();
  }

  /**
   * Says that a query is about to change tables, or without `tables` that nobody knows which. What
   * it gives says whether it has, and then has the resources that show them follow, in all tabs.
   * Only its first call counts. Call it once DuckDB has started: before that, other tabs do not hear.
   *
   * @internal For the ngx-duckkit packages; it may change in any release.
   */
  beginChange(tables?: readonly string[]): (changed: boolean) => void {
    let told = tables?.length === 0;
    const tell = told ? undefined : this.#changes?.begin(tables);
    return (changed) => {
      if (told) return;
      told = true;
      if (changed) this.#changed(tables);
      tell?.(changed);
    };
  }

  /** Without `tables`, it may be any. */
  #changed(tables: Iterable<string> = this.#versions.keys()): void {
    for (const table of tables)
      this.#version(table).update((version) => version + 1);
    this.#schemaVersion.update((version) => version + 1);
  }

  #version(table: string): WritableSignal<number> {
    const name = foldCase(table);
    let version = this.#versions.get(name);
    if (!version) this.#versions.set(name, (version = signal(0)));
    return version;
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
        startDuckDB(
          this.#options,
          (progress) => {
            this.#download.set(progress);
            return this.#downloadRead;
          },
          destroyed,
        ));
      // The app ends a worker of its own itself. We only use its database no more.
      const failing = WORKER_FAILURES.get(db) ?? new AbortController();
      const failure = failing.signal;
      const signals = [failure, destroyed];
      throwIfAborted(signals);
      // Before anything is read that another tab may change.
      this.#changes ??= this.#tabs?.changes((tables) => this.#changed(tables));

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
      failure.addEventListener('abort', () => {
        this.#started = undefined;
        if (!isTabClosed(failure.reason)) return this.#fail(failure.reason);
        // Nothing is wrong. The tab that people look at runs DuckDB next, rather than one in the
        // background, which the browser may slow down.
        if (document.visibilityState === 'visible')
          this.#start().catch(() => undefined);
      });
      this.#status.set('ready');
      for (const table of started.old) void this.#refreshOld(table, signals);
      const { bigint } = this.#options;
      const queue = new TaskQueue();
      const fail = (error: DuckkitError) => failing.abort(error);
      return {
        ...context,
        ...started,
        queue,
        failure,
        fail,
        destroyed,
        bigint,
        log: this.#queryLog(failure),
      };
    } catch (error) {
      if (db) await this.#release(db, connecting);
      throw error;
    }
  }

  /** The `log` of the app, if it has one, for a database that fails with `failure`. */
  #queryLog(failure: AbortSignal): QueryLog | undefined {
    const { log, instantiate } = this.#options;
    if (!log) return undefined;
    // Now, as a query may end after the injector is destroyed.
    const errors = this.#injector.get(ErrorHandler);
    return {
      // Called after an `await` in withSession(): outside the zone, and where no signal is tracked.
      tell: (entry) => {
        try {
          log(entry);
        } catch (error) {
          this.#zone.run(() => errors.handleError(error));
        }
      },
      // A database of the app goes on with the query when the injector is destroyed.
      ends: instantiate ? [failure] : [failure, this.#destroyed.signal],
    };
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

/**
 * Runs a query on a connection, with its values as parameters. Tells `watch` when DuckDB gets it.
 *
 * @internal
 */
export async function run(
  connection: AsyncDuckDBConnection,
  query: SqlQuery,
  signals: AbortSignals,
  watch?: QueryWatch,
): Promise<DuckDBArrowTable> {
  if (query.params.length === 0) {
    watch?.begin();
    return connection.query(query.text);
  }

  // Prepared also when all values are in the text, so that a query with values is one statement.
  const { text, params } = toSentQuery(query);
  watch?.begin();
  const statement = await connection.prepare(text);
  try {
    if (signals.some((signal) => signal?.aborted)) watch?.cancel();
    throwIfAborted(signals);
    return await statement.query(...params);
  } finally {
    // A statement that does not close must not hide the result, or the query's own error.
    await statement.close().catch(() => undefined);
  }
}

/** Whether it does no harm to run a query twice. */
function onlyReads(text: string): boolean {
  return READ.test(text) && !SEVERAL.test(text) && !CHANGE.test(text);
}
