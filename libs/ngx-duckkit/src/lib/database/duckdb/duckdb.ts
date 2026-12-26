import {
  DestroyRef,
  EnvironmentProviders,
  ErrorHandler,
  Injectable,
  Injector,
  NgZone,
  Signal,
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
import { SqlResultError, isSqlResultError } from '../../core/rows/errors';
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
import {
  TaskQueue,
  TimeLimit,
  abortable,
  throwIfAborted,
} from '../../core/tasks/tasks';
import { AbortSignals } from '../../core/tasks/types';
import { foldCase, tableKey } from '../catalog/catalog';
import {
  DuckDBStartError,
  SqlQueryError,
  queryTimedOut,
  toStartError,
} from '../errors/errors';
import { WORKER_FAILURES } from '../instantiate/constants';
import { startDuckDB } from '../instantiate/instantiate';
import { DuckDBInitContext } from '../instantiate/types';
import { QueryWatch } from '../log/log';
import { QueryLog } from '../log/types';
import { TableRefresher } from '../refresh/refresh';
import { RefreshOptions } from '../refresh/types';
import { checkEngine } from '../session/session';
import { DuckDBSession, SessionTask } from '../session/types';
import { startTables } from '../tables/tables';
import { StartedTables } from '../tables/types';
import type { SharedChanges } from '../tabs/shared-changes';
import { COPY_PREFIX } from '../to-file/constants';
import { writableFormat, writeFile } from '../to-file/to-file';
import { DUCKDB_OPTIONS, OPAQUE, READ, SEVERAL } from './constants';
import {
  DuckDBArrowTable,
  DuckDBOptions,
  DuckDBStatus,
  DuckDBTransaction,
  QueryOptions,
  TransactionOptions,
  TransactionQueryOptions,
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
  readonly #sessions = signal(0);
  readonly #error = signal<DuckkitError | undefined>(undefined);
  readonly #download = signal<DownloadProgress | undefined>(undefined);
  /** Whether anyone has read `download`. If not, a start does not ask the server for the total. */
  #downloadRead = false;
  /** Aborts when the injector is destroyed, which ends every query. */
  readonly #destroyed = new AbortController();
  #started: Promise<DuckDBSession> | undefined;
  /** Aborts when the database that runs or starts fails. There once it could. */
  #failing: AbortController | undefined;
  /** How often each table changed, by its name in lower case, as DuckDB compares names. */
  readonly #versions = new Map<string, WritableSignal<number>>();
  /** When each table was last loaded, by its folded name. */
  readonly #loadedAt = new Map<string, WritableSignal<number | undefined>>();
  /** Whether each table is currently refreshing, by its folded name. */
  readonly #refreshing = new Map<string, WritableSignal<boolean>>();
  /** Active overlapping refresh count per folded table name. */
  readonly #refreshCounts = new Map<string, number>();
  /** How often anything changed. */
  readonly #schemaVersion = signal(0);
  /** Tells the other tabs of changes, and hears of theirs, from the first start on. */
  #changes: SharedChanges | undefined;
  readonly #refresher = new TableRefresher({
    tables: this.#options.tables ?? {},
    injector: this.#injector,
    destroyed: this.#destroyed.signal,
    start: async (table) => {
      // Only the call that starts DuckDB knows that the rows are newer than itself.
      const starts = !this.#started;
      const session = await this.#start(table);
      return { session, refreshed: starts && session.refreshed === table };
    },
    begin: (tables) => this.beginChange(tables),
    tabs: this.#tabs,
    onRefresh: (table, active) => this.#setRefreshing(table, active),
  });

  /** `idle` until the first query, `loading` while DuckDB downloads, `tables` load and `init` runs, then `ready` or `error`. A worker that fails later gives `error` too. */
  readonly status = this.#status.asReadonly();
  /**
   * Increments each time a DuckDB session finishes starting, so dependents detect restarts even
   * when `status()` stayed `'ready'` between checks.
   *
   * @internal For the ngx-duckkit packages; it may change in any release.
   */
  readonly sessions = this.#sessions.asReadonly();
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
   * (`destroyed`), the tab that ran a shared database closed during a write (`tab-closed`) or the
   * query took longer than its `timeout` (`query-timeout`), and with the signal's reason once it
   * aborts. The first two name the query.
   *
   * A query aborted before its turn never runs; one that DuckDB is running finishes in the
   * worker, also after its `timeout`, and its result is dropped.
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
   * alone, one that cannot become rows is no error. After a `timeout`, DuckDB goes on with it all.
   *
   * A script is not one transaction. When a statement fails, DuckDB keeps what those before it did,
   * and runs none after it. With a syntax error, DuckDB 1 runs none at all, and DuckDB 2 those before
   * it. If the script had a `BEGIN`, that stays open, and every later query of the app is in it: with
   * DuckDB 2 they all fail until a `ROLLBACK`. Nor may a `BEGIN` and its `COMMIT` be in two calls, as
   * other queries run in between. For all or nothing, use a connection of your own, from
   * `database()`.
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
    { signal, timeout, changes = [], debugName }: QueryOptions = {},
    hasRows = true,
  ): Promise<T> {
    signal?.throwIfAborted();

    const task: SessionTask<T> = async (session, begun, watch, limit) => {
      const { connection, queue, failure, bigint } = session;
      const signals = [signal, failure, this.#destroyed.signal];
      const table = await queue.run(async () => {
        begun();
        // In the queue, as a write goes on, and changes the tables, also when nobody waits for it.
        const end = this.beginChange(changes);
        const running = run(connection, query, signals, watch, limit).catch(
          (cause: unknown) => {
            throw toQueryError(query, cause);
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
          end(hasSeveralStatements(query.text) || failure.aborted);
          throw error;
        }
      }, signals);
      return read(table, bigint);
    };
    return this.withSession(query, signal, task, timeout);
  }

  /**
   * Runs `fn` inside a transaction on a dedicated connection, with `sql` parameter binding,
   * `SqlQueryError` parsing and optional query logging. Commits when `fn` resolves, rolls back on
   * error or abort, notifies `changes` only after a successful commit, and always closes the
   * connection.
   *
   * @example
   * ```ts
   * await duckdb.transaction(
   *   async (tx) => {
   *     await tx.exec(sql`UPDATE accounts SET balance = balance - ${amount} WHERE id = ${from}`);
   *     await tx.exec(sql`UPDATE accounts SET balance = balance + ${amount} WHERE id = ${to}`);
   *   },
   *   { changes: ['accounts'] },
   * );
   * ```
   */
  async transaction<T>(
    fn: (tx: DuckDBTransaction) => Promise<T> | T,
    options: TransactionOptions = {},
  ): Promise<T> {
    const outerSignal = options.signal;
    outerSignal?.throwIfAborted();
    if (this.#destroyed.signal.aborted) throw this.#destroyed.signal.reason;

    return this.#zone.runOutsideAngular(async () => {
      const session = await abortable(this.#start(), [outerSignal]);
      const { db, failure, bigint } = session;
      const ends = [failure, this.#destroyed.signal];
      const lifeSignals = [outerSignal, ...ends];
      const connecting = db.connect();
      let connection: AsyncDuckDBConnection | undefined;
      const txQueue = new TaskQueue();
      let closed = false;
      let began = false;
      let committing = false;
      const end = this.beginChange(options.changes ?? []);

      const runInTx = <R>(
        query: SqlQuery,
        read: (table: DuckDBArrowTable, mode?: BigIntMode) => R,
        queryOptions: TransactionQueryOptions = {},
        hasRows = true,
      ): Promise<R> => {
        if (closed) {
          return Promise.reject(
            new Error('[ngx-duckkit] This transaction has already ended.'),
          );
        }
        const { signal, timeout, debugName } = queryOptions;
        if (timeout !== undefined && !(timeout > 0)) {
          throw new RangeError(
            `[ngx-duckkit] \`timeout\` takes milliseconds, more than 0, and not ${timeout}.`,
          );
        }
        signal?.throwIfAborted();
        const called = this.#options.log ? performance.now() : 0;
        const watch = session.log && new QueryWatch(session.log, query, called);
        const limit =
          timeout === undefined
            ? undefined
            : new TimeLimit(timeout, () => queryTimedOut(timeout));
        const signals = [signal, outerSignal, ...ends];
        const queued = txQueue.run(async () => {
          if (closed || !connection) {
            throw new Error(
              '[ngx-duckkit] This transaction has already ended.',
            );
          }
          limit?.begin();
          const running = run(connection, query, signals, watch, limit).catch(
            (cause: unknown) => {
              throw toQueryError(query, cause);
            },
          );
          watch?.follow(running, debugName, hasRows);
          try {
            const result = await abortable(running, [failure]);
            return result;
          } catch (error) {
            await checkEngine(session, error, ends);
            throw error;
          } finally {
            limit?.end();
          }
        }, signals);
        return abortable(queued, [...signals, limit?.signal])
          .then((table) => read(table, bigint))
          .catch((error: unknown) => {
            if (isSqlResultError(error)) {
              const { code, columns, message, cause } = error;
              throw new SqlResultError(code, columns, message, {
                query,
                cause,
              });
            }
            throw error;
          })
          .finally(() => limit?.end());
      };

      try {
        connection = await abortable(connecting, lifeSignals);
        const activeConnection = connection;
        const tx: DuckDBTransaction = {
          connection: activeConnection,
          async query<R>(
            input: SqlQueryInit,
            parserOrOptions?: SqlRowParser<R> | TransactionQueryOptions,
            parserOptions?: TransactionQueryOptions & SqlRowParserOptions,
          ): Promise<R[]> {
            const [parser, queryOptions] = isParser<R>(parserOrOptions)
              ? [parserOrOptions, parserOptions]
              : [undefined, parserOrOptions];
            const query = toSqlQuery(input);
            const rows = await runInTx(query, tableToRows, queryOptions);
            if (!parser) return rows as R[];
            return abortable(
              Promise.resolve(parseRows(rows, parser, query, parserOptions)),
              [queryOptions?.signal, outerSignal, ...ends],
            );
          },
          queryArrow(input, queryOptions) {
            return runInTx(toSqlQuery(input), (table) => table, queryOptions);
          },
          async exec(input, queryOptions) {
            await runInTx(
              toSqlQuery(input),
              () => undefined,
              queryOptions,
              false,
            );
          },
        };

        await abortable(
          activeConnection
            .query('SET errors_as_json = true')
            .catch(() => undefined),
          lifeSignals,
        );
        try {
          await abortable(
            activeConnection.query('BEGIN TRANSACTION'),
            lifeSignals,
          );
        } catch (error) {
          await checkEngine(session, error, ends);
          throw error;
        }
        began = true;
        const result = await abortable(
          Promise.resolve().then(() => this.#zone.run(() => fn(tx))),
          lifeSignals,
        );
        closed = true;
        await txQueue.run(() => Promise.resolve(), ends).catch(() => undefined);
        throwIfAborted(lifeSignals);
        committing = true;
        const commitQuery = toSqlQuery('COMMIT');
        try {
          await abortable(run(activeConnection, commitQuery, ends), ends).catch(
            (cause: unknown) => {
              throw toQueryError(commitQuery, cause);
            },
          );
        } catch (error) {
          await checkEngine(session, error, ends);
          throw error;
        }
        end(true);
        return result;
      } catch (error) {
        closed = true;
        await txQueue.run(() => Promise.resolve(), ends).catch(() => undefined);
        if (connection && began && !(committing && failure.aborted)) {
          await abortable(connection.query('ROLLBACK'), ends).catch(
            () => undefined,
          );
        }
        end(committing && failure.aborted);
        throw error;
      } finally {
        closed = true;
        if (!db.isDetached()) {
          if (connection) {
            await connection.close().catch(() => undefined);
          } else {
            void connecting
              .then((opened) => (db.isDetached() ? undefined : opened.close()))
              .catch(() => undefined);
          }
        }
      }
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
    { signal, timeout }: Pick<QueryOptions, 'signal' | 'timeout'> = {},
  ): Promise<File> {
    const query = toSqlQuery(input);
    // Before DuckDB starts for nothing.
    writableFormat(name);
    signal?.throwIfAborted();

    const task: SessionTask<File> = (session, begun, watch, limit) => {
      const { db, connection, queue, failure } = session;
      const signals = [signal, failure, this.#destroyed.signal];
      return queue.run(() => {
        begun();
        return this.writeToFile(
          db,
          connection,
          query,
          name,
          signals,
          watch,
          limit,
        );
      }, signals);
    };
    return this.withSession(query, signal, task, timeout);
  }

  /**
   * Writes the rows of `query` to a file using the given `connection`.
   *
   * @internal For the ngx-duckkit packages; it may change in any release.
   */
  writeToFile(
    db: AsyncDuckDB,
    connection: AsyncDuckDBConnection,
    query: SqlQuery,
    name: string,
    signals: AbortSignals,
    watch?: QueryWatch,
    limit?: TimeLimit,
  ): Promise<File> {
    return writeFile(db, query, name, (copy) => {
      const running = run(connection, copy, signals, watch, limit).catch(
        (cause: unknown) => {
          throw toQueryError(query, cause, COPY_PREFIX);
        },
      );
      watch?.follow(running, undefined);
      return running;
    });
  }

  /**
   * Runs `task`, which runs `query`, on the started database. When another tab ran that, and
   * closes, `task` runs again on the next one: if it had not `begun`, or if the query only reads,
   * and then once. Rejects when the worker fails or the injector is destroyed, also when `task`
   * goes on. `signal` counts only until `task` starts. With a `log`, `task` gets a `watch`, for a
   * query that belongs there.
   *
   * With a `timeout`, it also rejects that long after `task` has `begun`, and `task` gets the `limit`
   * that says so: to stop the query, if it can, and to `end()` once DuckDB has answered.
   *
   * @internal For the ngx-duckkit packages; it may change in any release.
   */
  withSession<T>(
    query: SqlQuery,
    signal: AbortSignal | undefined,
    task: SessionTask<T>,
    timeout?: number,
  ): Promise<T> {
    if (timeout !== undefined && !(timeout > 0))
      throw new RangeError(
        `[ngx-duckkit] \`timeout\` takes milliseconds, more than 0, and not ${timeout}.`,
      );
    const called = this.#options.log ? performance.now() : 0;
    return this.#zone.runOutsideAngular(async () => {
      for (let runs = 0; ; ) {
        const before = runs;
        const session = await abortable(this.#start(), [signal]);
        const { failure } = session;
        const ends = [failure, this.#destroyed.signal];
        const watch = session.log && new QueryWatch(session.log, query, called);
        const limit =
          timeout === undefined
            ? undefined
            : new TimeLimit(timeout, () => queryTimedOut(timeout));
        const begun = () => {
          runs++;
          limit?.begin();
        };
        const run = async () => {
          try {
            return await task(session, begun, watch, limit);
          } catch (error) {
            // DuckDB has answered. What follows may take a while.
            limit?.end();
            // Not for one that is cancelled, which would wait for the answer.
            await checkEngine(session, error, [signal, ...ends]);
            throw error;
          }
        };
        try {
          // DuckDB-WASM leaves its calls open when the worker ends.
          return await abortable(run(), [...ends, limit?.signal]);
        } catch (error) {
          // tableToRows() does not know the query; name it, as SqlQueryError does.
          if (isSqlResultError(error)) {
            const { code, columns, message, cause } = error;
            throw new SqlResultError(code, columns, message, { query, cause });
          }
          const { reason } = failure;
          if (error !== reason || !isTabClosed(reason)) throw error;
          if (runs > before && (runs > 1 || !onlyReads(query.text)))
            throw error;
        } finally {
          limit?.end();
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
    let onOnline: (() => void) | undefined;
    try {
      if (!navigator.onLine) {
        const online = new Promise<void>((resolve) => {
          onOnline = () => resolve();
          addEventListener('online', onOnline, { once: true });
        });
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
    } finally {
      if (onOnline) removeEventListener('online', onOnline);
    }
  }

  /**
   * Ends DuckDB at once, for a query that does not stop, as after a `timeout`. All that runs or waits
   * rejects with a `DuckkitError` (`worker-failed`), which is in `error()` too. The next query starts
   * DuckDB again, with `tables` and `init`. When it does not run, or still downloads, this does nothing.
   *
   * **It loses what is only in memory**: tables that you made after the start, and changes to
   * `tables`. So nothing calls this by itself. With `storage`, what was saved stays, and only the
   * write that runs is lost. When tabs share the database, DuckDB ends for all of them.
   *
   * A database from your own `instantiate` is yours to end: it only loses the connection, and goes on
   * with the query. `instantiate` is then called again. One from `instantiateDuckDB()` does end.
   */
  restart(): void {
    const failing = this.#failing;
    if (!failing || this.#destroyed.signal.aborted) return;
    const error = new DuckkitError(
      DUCKKIT_ERROR_CODE.WORKER_FAILED,
      '[ngx-duckkit] DuckDB.restart() ended DuckDB. The next query starts it again.',
    );
    const started = this.#started;
    // First, so that a query from now on does not wait for the start that ends here.
    this.#started = undefined;
    failing.abort(error);
    this.#fail(error);
    if (this.#options.instantiate)
      started
        ?.then(({ db, connection }) => this.#release(db, connection))
        .catch(() => undefined);
  }

  /**
   * When one of the `tables` of `provideDuckDB()` was last loaded (or refreshed), in epoch
   * milliseconds, or `undefined` if it has not been loaded yet.
   */
  lastLoadedAt(table: string): Signal<number | undefined> {
    return this.#loadedAtSignal(foldCase(table)).asReadonly();
  }

  /** Whether one of the `tables` of `provideDuckDB()` is currently refreshing. */
  isRefreshing(table: string): Signal<boolean> {
    return this.#refreshingSignal(foldCase(table)).asReadonly();
  }

  /**
   * How often `refresh()`, or a query with `changes`, has changed a table: a signal read, so what
   * reads it follows the table.
   *
   * @internal For `sqlResource()`; it may change in any release.
   */
  tableVersion(...parts: [string, ...string[]]): number {
    return this.#version(tableKey(parts))();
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
   * Notifies `sqlResource()` subscribers using `table()`, the schema tree, and other shared OPFS
   * tabs that `tables` changed (for example after writes on a custom connection). Without `tables`,
   * every tracked table is notified.
   */
  notifyChanged(
    tables?: readonly (string | readonly [string, ...string[]])[],
  ): void {
    this.beginChange(tables)(true);
  }

  /**
   * Says that a query is about to change tables, or without `tables` that nobody knows which. What
   * it gives says whether it has, and then has the resources that show them follow, in all tabs.
   * Only its first call counts. Call it once DuckDB has started: before that, other tabs do not hear.
   *
   * @internal For the ngx-duckkit packages; it may change in any release.
   */
  beginChange(
    tables?: readonly (string | readonly [string, ...string[]])[],
  ): (changed: boolean) => void {
    let told = tables?.length === 0;
    const keys = tables?.map(tableKey);
    const tell = told ? undefined : this.#changes?.begin(keys);
    return (changed) => {
      if (told) return;
      told = true;
      if (changed) this.#changed(keys);
      tell?.(changed);
    };
  }

  /** Without `tables`, it may be any. */
  #changed(keys: Iterable<string> = this.#versions.keys()): void {
    for (const key of keys)
      this.#version(foldCase(key)).update((version) => version + 1);
    this.#schemaVersion.update((version) => version + 1);
  }

  #syncLoads(tables?: readonly string[]): void {
    const started = this.#started;
    const configured = this.#options.tables;
    if (!started || !configured) return;
    const names = Object.keys(configured);
    if (names.length === 0) return;
    if (tables) {
      const changed = new Set(tables.map(foldCase));
      if (!names.some((name) => changed.has(foldCase(name)))) return;
    }
    void started
      .then((session) =>
        session.queue.run(
          () => session.loads.read(),
          [session.failure, this.#destroyed.signal],
        ),
      )
      .catch(() => undefined);
  }

  #setRefreshing(table: string, active: boolean): void {
    const key = foldCase(table);
    const next = Math.max(
      0,
      (this.#refreshCounts.get(key) ?? 0) + (active ? 1 : -1),
    );
    this.#refreshCounts.set(key, next);
    this.#refreshingSignal(key).set(next > 0);
  }

  #version(key: string): WritableSignal<number> {
    let version = this.#versions.get(key);
    if (!version) this.#versions.set(key, (version = signal(0)));
    return version;
  }

  #loadedAtSignal(key: string): WritableSignal<number | undefined> {
    let loaded = this.#loadedAt.get(key);
    if (!loaded) this.#loadedAt.set(key, (loaded = signal(undefined)));
    return loaded;
  }

  #refreshingSignal(key: string): WritableSignal<boolean> {
    let active = this.#refreshing.get(key);
    if (!active) this.#refreshing.set(key, (active = signal(false)));
    return active;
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

  /** For `refresh()`, with the table that it wants the newest rows of. */
  #start(newest?: string): Promise<DuckDBSession> {
    const destroyed = this.#destroyed.signal;
    if (destroyed.aborted) return Promise.reject(destroyed.reason);
    if (!this.#started) {
      // The first query may come from a computed(), which must not write signals, nor depend on
      // those that starting reads.
      // Outside, so that the worker and its listeners are created there.
      const started = this.#zone.runOutsideAngular(() =>
        untracked(() => this.#boot(newest)),
      );
      this.#started = started;
      // Forget a failed start, so that the next query tries again. This runs after #boot() has
      // returned its promise, even when the start failed before its first `await`.
      started.catch((error: DuckDBStartError) => {
        // Unless restart() has ended it, and said why.
        if (this.#started !== started) return;
        this.#started = undefined;
        if (!destroyed.aborted) this.#fail(error);
      });
    }
    return abortable(this.#started, [destroyed]);
  }

  async #boot(newest?: string): Promise<DuckDBSession> {
    this.#status.set('loading');
    this.#error.set(undefined);
    const destroyed = this.#destroyed.signal;
    for (;;) {
      try {
        return await this.#open(newest);
      } catch (cause) {
        // The tab that ran it closed meanwhile, which says nothing about the next one.
        if (isTabClosed(cause) && !destroyed.aborted) continue;
        throw toStartError(cause);
      }
    }
  }

  async #open(newest?: string): Promise<DuckDBSession> {
    const destroyed = this.#destroyed.signal;
    let db: AsyncDuckDB | undefined;
    let connecting: Promise<AsyncDuckDBConnection> | undefined;
    let failing: AbortController | undefined;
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
      const own = (failing = WORKER_FAILURES.get(db) ?? new AbortController());
      const failure = own.signal;
      const signals = [failure, destroyed];
      throwIfAborted(signals);
      this.#failing = own;
      // Before anything is read that another tab may change.
      this.#changes ??= this.#tabs?.changes((tables) => {
        this.#changed(tables);
        this.#syncLoads(tables);
      });

      connecting = db.connect();
      const connection = await abortable(connecting, signals);
      const context: DuckDBInitContext = { db, connection };
      const prepare = () => this.#prepare(context, signals, newest);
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
      failure.addEventListener(
        'abort',
        () => {
          if (destroyed.aborted) return;
          this.#started = undefined;
          this.#failing = undefined;
          if (!isTabClosed(failure.reason)) return this.#fail(failure.reason);
          // Nothing is wrong. The tab that people look at runs DuckDB next, rather than one in the
          // background, which the browser may slow down.
          if (document.visibilityState === 'visible')
            this.#start().catch(() => undefined);
        },
        { signal: destroyed },
      );
      this.#sessions.update((n) => n + 1);
      this.#status.set('ready');
      for (const table of started.old) void this.#refreshOld(table, signals);
      const { bigint } = this.#options;
      const queue = new TaskQueue();
      const fail = (error: DuckkitError) => own.abort(error);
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
      if (this.#failing === failing) this.#failing = undefined;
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
    newest: string | undefined,
  ): Promise<StartedTables> {
    const { tables = {}, init, storage, instantiate } = this.#options;
    const started = await startTables(
      tables,
      context,
      this.#injector,
      signals,
      storage !== undefined && !instantiate,
      newest,
      (name, loadedAt) => this.#loadedAtSignal(foldCase(name)).set(loadedAt),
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
 * Runs a query on a connection, with its values as parameters. Tells `watch` when DuckDB gets it, and
 * `limit` when it has answered.
 *
 * @internal
 */
export async function run(
  connection: AsyncDuckDBConnection,
  query: SqlQuery,
  signals: AbortSignals,
  watch?: QueryWatch,
  limit?: TimeLimit,
): Promise<DuckDBArrowTable> {
  try {
    return await send(connection, query, signals, watch, limit);
  } finally {
    limit?.end();
  }
}

async function send(
  connection: AsyncDuckDBConnection,
  query: SqlQuery,
  signals: AbortSignals,
  watch: QueryWatch | undefined,
  limit: TimeLimit | undefined,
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
    // Preparing it took all the time, which belongs in the log.
    limit?.signal.throwIfAborted();
    if (signals.some((signal) => signal?.aborted)) watch?.cancel();
    throwIfAborted(signals);
    return await statement.query(...params);
  } finally {
    // A statement that does not close must not hide the result, or the query's own error.
    await statement.close().catch(() => undefined);
  }
}

/** What a query rejects with: `cause`, if that is an error of ours, such as that it took too long. */
function toQueryError(
  query: SqlQuery,
  cause: unknown,
  prefix?: string,
): DuckkitError {
  return isDuckkitError(cause)
    ? cause
    : new SqlQueryError(query, cause, prefix);
}

function hasSeveralStatements(text: string): boolean {
  return SEVERAL.test(maskSql(text));
}

/** Whether it does no harm to run a query twice. */
function onlyReads(text: string): boolean {
  const masked = maskSql(text);
  return !SEVERAL.test(masked) && isReadCode(masked);
}

/** Replaces comments with spaces and quoted tokens with `_`, preserving length and nested comments. */
function maskSql(text: string): string {
  let masked = '';
  const opaque = new RegExp(OPAQUE);
  for (let match; (match = opaque.exec(text)); ) {
    const { 0: part, index } = match;
    const comment = part.startsWith('/*');
    const end = comment ? commentEnd(text, index) : index + part.length;
    const blank = comment || part.startsWith('--');
    masked +=
      text.slice(masked.length, index) +
      (blank ? ' ' : '_').repeat(end - index);
    opaque.lastIndex = end;
  }
  return masked + text.slice(masked.length);
}

function commentEnd(text: string, from: number): number {
  let depth = 0;
  for (const { 0: edge, index } of text.slice(from).matchAll(/\/\*|\*\//g)) {
    depth += edge === '/*' ? 1 : -1;
    if (depth === 0) return from + index + edge.length;
  }
  return text.length;
}

function isReadCode(code: string): boolean {
  let trimmed = code.trim();
  while (trimmed.startsWith('(')) {
    const close = matchingParen(trimmed, 0);
    if (close < 0) return false;
    if (close === trimmed.length - 1) {
      trimmed = trimmed.slice(1, -1).trim();
    } else {
      return isReadCode(trimmed.slice(1, close));
    }
  }
  if (/^with\b/i.test(trimmed)) return afterWith(trimmed);
  return READ.test(trimmed);
}

function matchingParen(text: string, open: number): number {
  let depth = 0;
  for (let i = open; i < text.length; i += 1) {
    if (text[i] === '(') depth += 1;
    else if (text[i] === ')') {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function afterWith(code: string): boolean {
  let i = 4;
  while (i < code.length) {
    const open = code.indexOf('(', i);
    if (open < 0) return false;
    const close = matchingParen(code, open);
    if (close < 0) return false;
    const before = code.slice(i, open).trim();
    const isBody = /\bas(?:\s+(?:not\s+)?materialized)?$/i.test(before);
    if (isBody && !isReadCode(code.slice(open + 1, close))) return false;
    i = close + 1;
    while (i < code.length && /\s/.test(code.charAt(i))) i += 1;
    if (code[i] === ',') {
      i += 1;
      continue;
    }
    if (!isBody && /^(?:as|using)\b/i.test(code.slice(i))) continue;
    if (!isBody) return false;
    return isReadCode(code.slice(i));
  }
  return false;
}
