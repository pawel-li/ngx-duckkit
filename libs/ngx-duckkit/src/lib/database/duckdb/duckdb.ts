import {
  DestroyRef,
  EnvironmentProviders,
  Injectable,
  Injector,
  inject,
  makeEnvironmentProviders,
  runInInjectionContext,
  signal,
} from '@angular/core';
import type { AsyncDuckDB, AsyncDuckDBConnection } from '@duckdb/duckdb-wasm';
import { instantiateDuckDB } from '../instantiate/instantiate';
import { tableToRows } from '../../core/rows/rows';
import { ArrowTable, SqlRow } from '../../core/rows/types';
import { toSqlQuery } from '../../core/sql/sql';
import { SqlInput, SqlParam, SqlQuery } from '../../core/sql/types';
import { DUCKDB_OPTIONS } from './constants';
import {
  DuckDBInitContext,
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
 * DuckDB starts lazily, on the first query. All queries share one connection.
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
  readonly #error = signal<Error | undefined>(undefined);
  #started: Promise<DuckDBInitContext> | undefined;
  #destroyed = false;

  /** `idle` until the first query, `loading` while DuckDB downloads and `init` runs, then `ready` or `error`. */
  readonly status = this.#status.asReadonly();
  /** Why starting failed, while `status` is `error`. The next query tries again. */
  readonly error = this.#error.asReadonly();

  constructor() {
    inject(DestroyRef).onDestroy(() => {
      this.#destroyed = true;
      this.#started?.then(({ db }) => db.terminate()).catch(() => undefined);
    });
  }

  /**
   * Runs a query and returns its rows as plain objects.
   *
   * Values bound with the {@link sql} tag are sent as prepared-statement parameters. The row
   * type is not checked; pass the rows to `parseRows()` to validate them, as `sqlResource()`
   * does with a schema. When DuckDB rejects the query, the promise rejects with a
   * {@link SqlQueryError} that names the query.
   */
  async query<T = SqlRow>(
    input: SqlInput,
    options: QueryOptions = {},
  ): Promise<T[]> {
    const { signal } = options;
    const query = toSqlQuery(input);
    signal?.throwIfAborted();

    const failed = (cause: unknown): never => {
      throw new SqlQueryError(query, cause);
    };

    const { connection } = await abortable(this.#start(), signal);
    const table = await abortable(run(connection, query).catch(failed), signal);
    try {
      return tableToRows(table, this.#options.bigint) as T[];
    } catch (cause) {
      return failed(cause);
    }
  }

  /**
   * The DuckDB-WASM database, started if it was not yet: to register files, insert Arrow
   * tables or anything else the DuckDB-WASM API offers. Call it early to warm DuckDB up.
   */
  database(): Promise<AsyncDuckDB> {
    return this.#start().then(({ db }) => db);
  }

  /** The connection queries run on, started if it was not yet. */
  connection(): Promise<AsyncDuckDBConnection> {
    return this.#start().then(({ connection }) => connection);
  }

  #start(): Promise<DuckDBInitContext> {
    if (this.#destroyed) {
      return Promise.reject(
        new Error(
          '[ngx-duckkit] DuckDB was used after its injector was destroyed.',
        ),
      );
    }
    if (!this.#started) {
      const started = this.#boot();
      this.#started = started;
      // Forget a failed start, so that the next query tries again. This runs after #boot() has
      // returned its promise, even when the start failed before its first `await`.
      started.catch(() => {
        if (this.#started === started) this.#started = undefined;
      });
    }
    return this.#started;
  }

  async #boot(): Promise<DuckDBInitContext> {
    this.#status.set('loading');
    this.#error.set(undefined);

    let db: AsyncDuckDB | undefined;
    try {
      db = await (this.#options.instantiate?.() ??
        instantiateDuckDB(this.#options));
      const started: DuckDBInitContext = { db, connection: await db.connect() };
      const init = this.#options.init;
      if (init)
        await runInInjectionContext(this.#injector, () => init(started));

      this.#status.set('ready');
      return started;
    } catch (cause) {
      const error = cause instanceof Error ? cause : new Error(String(cause));
      this.#status.set('error');
      this.#error.set(error);
      await db?.terminate().catch(() => undefined);
      throw error;
    }
  }
}

/**
 * Thrown when DuckDB rejects a query, such as for a syntax error or a missing table, or when its
 * result cannot be read. The message is DuckDB's; `query` is what ran, and `cause` the original
 * error.
 */
export class SqlQueryError extends Error {
  override readonly name = 'SqlQueryError';

  constructor(
    /** The query that failed, with its parameters. */
    readonly query: SqlQuery,
    cause: unknown,
  ) {
    super(cause instanceof Error ? cause.message : String(cause), { cause });
  }
}

/** The factory `DuckDB` falls back to where no {@link provideDuckDB} is in scope. */
function missingProvider(): never {
  throw new Error(
    '[ngx-duckkit] No DuckDB database here. Add provideDuckDB() to the application providers, or to the providers of the route that uses it.',
  );
}

async function run(
  connection: AsyncDuckDBConnection,
  query: SqlQuery,
): Promise<ArrowTable> {
  if (query.params.length === 0) return connection.query(query.text);

  const statement = await connection.prepare(query.text);
  try {
    return await statement.query(...query.params.map(toParam));
  } finally {
    await statement.close();
  }
}

/** DuckDB-WASM sends parameters as JSON, which has no `bigint`, `Date` or `undefined`. */
function toParam(value: SqlParam): string | number | boolean | null {
  if (value === undefined) return null;
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'bigint') {
    const safe =
      value <= BigInt(Number.MAX_SAFE_INTEGER) &&
      value >= BigInt(Number.MIN_SAFE_INTEGER);
    return safe ? Number(value) : value.toString();
  }
  return value;
}

/** Settles like `promise`, unless `signal` aborts first; then rejects with its reason. */
function abortable<T>(
  promise: Promise<T>,
  signal: AbortSignal | undefined,
): Promise<T> {
  if (!signal) return promise;
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    if (signal.aborted) return onAbort();
    signal.addEventListener('abort', onAbort, { once: true });
    promise
      .then(resolve, reject)
      .finally(() => signal.removeEventListener('abort', onAbort));
  });
}
