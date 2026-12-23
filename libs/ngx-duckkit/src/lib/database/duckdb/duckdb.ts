import {
  DestroyRef,
  EnvironmentProviders,
  Injectable,
  Injector,
  inject,
  makeEnvironmentProviders,
  runInInjectionContext,
  signal,
  untracked,
} from '@angular/core';
import type { AsyncDuckDB, AsyncDuckDBConnection } from '@duckdb/duckdb-wasm';
import { toStartError } from '../instantiate/errors';
import { WORKER_FAILURES } from '../instantiate/constants';
import { instantiateDuckDB } from '../instantiate/instantiate';
import { DUCKKIT_ERROR_CODE } from '../../core/errors/constants';
import { DuckkitError } from '../../core/errors/errors';
import { SqlResultError } from '../../core/rows/errors';
import { tableToRows } from '../../core/rows/rows';
import { ArrowTable, SqlRow } from '../../core/rows/types';
import { toSqlQuery } from '../../core/sql/sql';
import { SqlParam, SqlQuery, SqlQueryInit } from '../../core/sql/types';
import { TaskQueue, abortable, throwIfAborted } from '../../core/tasks/tasks';
import { AbortSignals } from '../../core/tasks/types';
import { DUCKDB_OPTIONS } from './constants';
import { SqlQueryError } from './errors';
import {
  DuckDBInitContext,
  DuckDBOptions,
  DuckDBSession,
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
 *       init: ({ connection }) =>
 *         connection.query(`CREATE TABLE trips AS FROM 'https://example.com/trips.parquet'`),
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
 * again, `init` included.
 */
@Injectable({
  providedIn: 'root',
  // Reached only when no provideDuckDB() is in scope.
  useFactory: missingProvider,
})
export class DuckDB {
  readonly #options: DuckDBOptions =
    inject(DUCKDB_OPTIONS, { optional: true }) ?? {};
  readonly #injector = inject(Injector);
  readonly #status = signal<DuckDBStatus>('idle');
  readonly #error = signal<DuckkitError | undefined>(undefined);
  /** Aborts when the injector is destroyed, which ends every query. */
  readonly #destroyed = new AbortController();
  #started: Promise<DuckDBSession> | undefined;

  /** `idle` until the first query, `loading` while DuckDB downloads and `init` runs, then `ready` or `error`. A worker that fails later gives `error` too. */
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
   * start, a `DuckkitError` when the worker fails (`worker-failed`) or the injector is destroyed
   * (`destroyed`), and with the signal's reason once it aborts. The first two name the query.
   *
   * A query aborted before its turn never runs; one that DuckDB is running finishes in the
   * worker, and its result is dropped.
   */
  async query<T = SqlRow>(
    input: SqlQueryInit,
    options: QueryOptions = {},
  ): Promise<T[]> {
    const query = toSqlQuery(input);
    const table = await this.#inTurn(options, (run) => run(query));
    return this.#toRows<T>(table, query);
  }

  /**
   * Runs queries with none of the app's in between, as a transaction needs on a connection that
   * everything shares. Inside `task`, use the function it receives: `DuckDB.query()` would wait
   * for the task itself to end.
   *
   * @internal For the ngx-duckkit packages; it may change in any release.
   */
  exclusively<T>(
    task: (query: (input: SqlQueryInit) => Promise<SqlRow[]>) => Promise<T>,
    options: QueryOptions = {},
  ): Promise<T> {
    return this.#inTurn(options, (run) =>
      task(async (input) => {
        const query = toSqlQuery(input);
        return this.#toRows(await run(query), query);
      }),
    );
  }

  /** Starts DuckDB if needed, waits for the queries before this one, then runs `task`. */
  async #inTurn<T>(
    { signal }: QueryOptions,
    task: (run: (query: SqlQuery) => Promise<ArrowTable>) => Promise<T>,
  ): Promise<T> {
    signal?.throwIfAborted();
    const { connection, queue, failure } = await abortable(this.#start(), [
      signal,
    ]);
    const signals = [signal, failure, this.#destroyed.signal];
    return queue.run(
      () =>
        task(async (query) => {
          throwIfAborted(signals);
          return run(connection, query, signals).catch((cause: unknown) => {
            throw new SqlQueryError(query, cause);
          });
        }),
      signals,
    );
  }

  #toRows<T>(table: ArrowTable, query: SqlQuery): T[] {
    try {
      return tableToRows(table, this.#options.bigint) as T[];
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
      const started = untracked(() => this.#boot());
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
    let db: AsyncDuckDB | undefined;
    let connecting: Promise<AsyncDuckDBConnection> | undefined;
    try {
      db = await (this.#options.instantiate?.() ??
        instantiateDuckDB(this.#options));
      const failure = WORKER_FAILURES.get(db);
      const signals = [failure, destroyed];
      throwIfAborted(signals);

      connecting = db.connect();
      const connection = await abortable(connecting, signals);
      const context: DuckDBInitContext = { db, connection };
      const init = this.#options.init;
      if (init) {
        const done = runInInjectionContext(this.#injector, () => init(context));
        await abortable(Promise.resolve(done), signals);
      }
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
        this.#fail(failure.reason);
      });
      this.#status.set('ready');
      return { ...context, queue: new TaskQueue(), failure };
    } catch (cause) {
      const error = toStartError(cause);
      if (!destroyed.aborted) this.#fail(error);
      if (db) await this.#release(db, connecting);
      throw error;
    }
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
