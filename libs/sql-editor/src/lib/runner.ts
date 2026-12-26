import {
  DestroyRef,
  Injector,
  ResourceRef,
  Signal,
  assertInInjectionContext,
  computed,
  inject,
  resource,
  signal,
  untracked,
} from '@angular/core';
import {
  DuckDB,
  QueryOptions,
  SqlColumn,
  SqlQuery,
  SqlRow,
  isSqlQueryError,
  toSqlQuery,
} from 'ngx-duckkit';
import { ChangeTracker } from './change-tracker';
import { RunOptions, SeparateConnection, StatementResult } from './connection';
import { keepPreviousResource } from './keep-previous';
import {
  SqlStatement,
  assertLimit,
  limitRows,
  splitStatements,
  withoutLimit,
  withoutLimitText,
} from './statements';
import { SqlEditorError, SqlRunRequest } from './types';

/** Options for {@link sqlRunner}. */
export interface SqlRunnerOptions {
  /**
   * The most rows to return. Reactive: when it changes, the last query runs again, unless it
   * writes.
   */
  readonly limit?: (() => number | undefined) | undefined;
  /**
   * How long DuckDB may take for a statement, in milliseconds. Then `rows` has an error, with the code
   * `query-timeout`, and the statements after it do not run. DuckDB stops, and undoes that statement,
   * where `cancel()` could stop it. Otherwise it goes on to its end, and the next run waits for that.
   */
  readonly timeout?: number | undefined;
  /**
   * Keeps the previous `rows`, `columns` and `limited` values on show while a new query loads,
   * instead of clearing them. Going idle (for example via `cancel()` while loading) clears them.
   */
  readonly keepPrevious?: boolean | undefined;
  /** Needed only outside an injection context. */
  readonly injector?: Injector | undefined;
}

/** Runs the SQL a person types: see {@link sqlRunner}. */
export interface SqlRunner {
  /**
   * The rows of the last statement: a resource, idle until the first `run()`, with the same
   * members as a `sqlResource()`.
   */
  readonly rows: ResourceRef<SqlRow[] | undefined>;
  /**
   * The columns of `rows`, also when the result is empty. None while there is no result, and for
   * rows of your own that you `set()`.
   */
  readonly columns: Signal<readonly SqlColumn[]>;
  /** Why it failed, with the place in the editor's text where DuckDB gives one. */
  readonly error: Signal<SqlEditorError | undefined>;
  /** Whether there were more rows than the limit, which `rows` does not have. */
  readonly limited: Signal<boolean>;
  /** The last statement text executed (or currently executing), or `undefined` before any run. */
  readonly query: Signal<string | undefined>;
  /** Runs SQL, also when it is the same as before. Blank text does nothing. */
  run(request: SqlRunRequest | string): void;
  /**
   * Writes the full (unlimited) rows of the last read statement to a file using this runner's own
   * connection, so temporary tables created earlier in the session are visible.
   */
  toFile(
    name: string,
    options?: Pick<QueryOptions, 'signal' | 'timeout'>,
  ): Promise<File>;
  /**
   * Stops the last run while it is under way, if it only reads: `rows` is idle then, without an
   * error. One that writes goes on, as it would be left half done. When nothing runs, it does
   * nothing, and `rows` keeps its result.
   */
  cancel(): void;
  /**
   * Runs a read-only schema query on this runner's connection once it is open.
   *
   * @internal For `ngx-duckkit-schema-tree`; it may change in any release.
   */
  readSchema(
    query: SqlQuery,
    signal: AbortSignal,
  ): Promise<readonly SqlRow[] | undefined>;
}

/** A statement as it goes to DuckDB. */
interface Step {
  readonly statement: SqlStatement;
  readonly query: SqlQuery;
  /** Whether it went through `limitRows()`, with or without a limit. */
  readonly wrapped: boolean;
}

/** What belongs to the rows of a result. */
interface Details {
  readonly columns: readonly SqlColumn[];
  /** Whether there were more rows after them. */
  readonly limited: boolean;
}

/** What one `run()` does. */
interface Plan {
  readonly from: number;
  readonly limit: number | undefined;
  readonly steps: readonly Step[];
  /** Whether it only returns rows, so that a newer run can replace it. */
  readonly reads: boolean;
}

/**
 * Connects an editor to the page's DuckDB as a resource: the editor's `run` event goes in, and
 * rows and errors come out. Call it where you can call `inject()`.
 *
 * Several statements run one after the other, up to the first that fails, and the rows are those
 * of the last one. A newer `run()` stops one that only reads; one that writes finishes first.
 * A transaction must end in the text that begins it, or it is rolled back.
 *
 * It has a connection of its own: a `USE`, a `SET` or a temporary table stays for the next run, and
 * the queries of the app do not notice. They also run while a long one does.
 *
 * After a text that may have changed something, each `sqlResource()` that names a table with
 * `table()` runs again, as nobody knows which tables it changed. So does `databaseSchema()`.
 *
 * The text runs as it is, with everything the page's database allows, so only
 * run text from the person using the page.
 *
 * @example
 * ```ts
 * readonly runner = sqlRunner({ limit: () => 100 });
 * ```
 * ```html
 * <div dkEditor [error]="runner.error()" (run)="runner.run($event)"></div>
 * ```
 */
export function sqlRunner(options: SqlRunnerOptions = {}): SqlRunner {
  if (!options.injector) assertInInjectionContext(sqlRunner);
  const injector = options.injector ?? inject(Injector);
  // Its own, so that what people write does not change or hold up the queries of the app.
  const duckdb = injector.get(DuckDB);
  const connection = new SeparateConnection(duckdb);
  const limit = () => options.limit?.();

  /** A new object for each `run()`, so the same text runs again. */
  const request = signal<
    { from: number; statements: readonly SqlStatement[] } | undefined
  >(undefined);

  const plan = computed<Plan | undefined>(() => {
    const requested = request();
    if (!requested) return undefined;
    const { from, statements } = requested;
    // Read without tracking when something writes, as a new limit must not write again.
    const reads = statements.every((statement) => statement.reads);
    const max = reads ? limit() : untracked(limit);
    const last = statements.length - 1;
    return {
      from,
      reads,
      limit: max,
      steps: statements.map((statement, i) => {
        const wrapped = i === last && statement.reads;
        // Before one is added: that would make a limit of -1 one of 0.
        if (wrapped && max !== undefined) assertLimit(max);
        const text = wrapped
          ? // One more, to know whether there are more.
            limitRows(statement, max === undefined ? max : max + 1)
          : statement.text;
        return { statement, wrapped, query: toSqlQuery(text) };
      }),
    };
  });

  /** Kept by the rows, so that they always belong to those that `rows` holds. */
  const details = new WeakMap<readonly SqlRow[], Details>();

  /** The run before, which a new one waits for. */
  let last: Promise<unknown> = Promise.resolve();

  // What still writes finishes first.
  injector
    .get(DestroyRef)
    .onDestroy(
      () => void last.then(() => connection.close()).catch(() => undefined),
    );

  const start = (
    { steps, limit: max }: Plan,
    signal?: AbortSignal,
  ): Promise<SqlRow[]> => {
    let onTimeout: (error: Error) => void = () => undefined;
    const timedOut = new Promise<never>((_, reject) => (onTimeout = reject));
    const result = last.then(async () => {
      signal?.throwIfAborted();
      const { rows: all, columns } = await execute(duckdb, connection, steps, {
        signal,
        timeout: options.timeout,
        onTimeout,
      });
      const limited =
        !!steps.at(-1)?.wrapped && max !== undefined && all.length > max;
      const rows = limited ? all.slice(0, max) : all;
      details.set(rows, { columns, limited });
      return rows;
    });
    last = result.catch(() => undefined);
    // The error does not wait until DuckDB has stopped, but the next run does.
    const settled = Promise.race([result, timedOut]);
    // One that a newer run replaces has nobody to hear of it.
    settled.catch(() => undefined);
    return settled;
  };

  /**
   * What `run()` started itself, as it writes: the resource never loads one that a newer run
   * replaces first, and stopping between two writes would leave the work half done. In both
   * cases nothing would say so.
   */
  const writing = new WeakMap<Plan, Promise<SqlRow[]>>();

  const resourceOptions = {
    params: () => plan(),
    loader: ({
      params,
      abortSignal,
    }: {
      params: Plan;
      abortSignal: AbortSignal;
    }) => {
      const started = writing.get(params);
      // Once only, as reload() runs it again.
      writing.delete(params);
      return started ?? start(params, params.reads ? abortSignal : undefined);
    },
    injector,
    debugName: 'sqlRunner',
  };
  const rows = options.keepPrevious
    ? keepPreviousResource(resourceOptions)
    : resource(resourceOptions);

  const error = computed<SqlEditorError | undefined>(() => {
    const thrown = rows.error();
    if (!thrown) return undefined;
    // The message ends with the line of the SQL that ran, which may have a limit around it.
    const [message = ''] = thrown.message.split('\n\nLINE ');
    if (!isSqlQueryError(thrown) || thrown.position === undefined) {
      return { message };
    }
    const current = plan();
    const step = current?.steps.find(({ query }) => query === thrown.query);
    if (!current || !step) return { message };
    const { statement, wrapped } = step;
    const position = wrapped
      ? withoutLimit(statement, thrown.position)
      : thrown.position;
    return {
      message: wrapped
        ? withoutLimitText(statement, message, position)
        : message,
      position: current.from + statement.from + position,
    };
  });

  const shown = computed(() =>
    rows.hasValue() ? details.get(rows.value()) : undefined,
  );
  const columns = computed(() => shown()?.columns ?? NO_COLUMNS);
  const limited = computed(() => shown()?.limited ?? false);
  const query = computed(() => plan()?.steps.at(-1)?.statement.text);

  return {
    rows,
    columns,
    error,
    limited,
    query,
    run(input) {
      const { text, from } =
        typeof input === 'string' ? { text: input, from: 0 } : input;
      const statements = splitStatements(text);
      if (statements.length === 0) return;
      request.set({ from, statements });
      if (statements.every(({ reads }) => reads)) return;
      try {
        const next = untracked(plan);
        if (next) writing.set(next, start(next));
      } catch {
        // The limit is not valid. The resource reads plan() too, and holds the error.
      }
    },
    toFile(name, exportOptions) {
      const statement = untracked(plan)?.steps.at(-1)?.statement;
      if (!statement) {
        return Promise.reject(
          new Error(
            '[ngx-duckkit-sql-editor] There is no query to write to a file. Run a query first.',
          ),
        );
      }
      if (!statement.reads) {
        return Promise.reject(
          new Error(
            '[ngx-duckkit-sql-editor] Only a query that returns rows can be written to a file.',
          ),
        );
      }
      const signal = exportOptions?.signal;
      if (signal?.aborted) return Promise.reject(signal.reason);
      const exported = last.then(() => {
        signal?.throwIfAborted();
        return connection.toFile(toSqlQuery(statement.text), name, {
          signal,
          timeout: exportOptions?.timeout,
        });
      });
      last = exported.catch(() => undefined);
      return raceAbort(exported, signal);
    },
    cancel() {
      untracked(() => {
        // Without a request the resource is idle, and aborts what it loads.
        if (rows.isLoading() && plan()?.reads) request.set(undefined);
      });
    },
    readSchema(schemaQuery, signal) {
      if (!connection.hasConnection) return Promise.resolve(undefined);
      if (signal.aborted) return Promise.reject(signal.reason);
      const reading = last.then(() => {
        signal.throwIfAborted();
        return connection.readSchema(schemaQuery, signal);
      });
      last = reading.catch(() => undefined);
      return raceAbort(reading, signal);
    },
  };
}

function raceAbort<T>(
  promise: Promise<T>,
  signal: AbortSignal | undefined,
): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      },
    );
  });
}

const NO_COLUMNS: readonly SqlColumn[] = [];

/** Runs the statements up to the first that fails, and gives the result of the last one. */
async function execute(
  duckdb: DuckDB,
  connection: SeparateConnection,
  steps: readonly Step[],
  options: RunOptions,
): Promise<StatementResult> {
  let result: StatementResult = { rows: [], columns: NO_COLUMNS };
  let began = false;
  let open = false;
  const changes = new ChangeTracker(duckdb);
  try {
    // One by one: DuckDB-WASM returns the rows of the first of several statements.
    for (const { query, statement } of steps) {
      result = await changes.follow(statement, (onStart) =>
        connection.run(statement, query, { ...options, onStart }),
      );
      began ||= statement.begins;
    }
  } finally {
    // When the text has ended it already, there is nothing to roll back, and DuckDB rejects.
    const [rollback] = began ? splitStatements('ROLLBACK') : [];
    if (rollback) {
      open = await connection.run(rollback, toSqlQuery(rollback.text)).then(
        () => true,
        () => false,
      );
    }
    // Once for the whole text, also when it failed: DuckDB keeps what came before.
    changes.end(open);
  }
  if (open) {
    throw new Error(
      'The transaction was rolled back, as it had no COMMIT. Run BEGIN and COMMIT together.',
    );
  }
  return result;
}
