import {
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
  SqlQuery,
  SqlQueryError,
  SqlRow,
  toSqlQuery,
} from 'ngx-duckkit';
import {
  SqlStatement,
  limitRows,
  splitStatements,
  withoutLimit,
  withoutLimitBracket,
} from './statements';
import { SqlEditorError, SqlRunRequest } from './types';

/** Options for {@link sqlRunner}. */
export interface SqlRunnerOptions {
  /**
   * The most rows to return. Reactive: when it changes, the last query runs again, unless it
   * writes.
   */
  readonly limit?: () => number | undefined;
  /** Needed only outside an injection context. */
  readonly injector?: Injector;
}

/** Runs the SQL a person types: see {@link sqlRunner}. */
export interface SqlRunner {
  /**
   * The rows of the last statement: a resource, idle until the first `run()`, with the same
   * members as a `sqlResource()`.
   */
  readonly rows: ResourceRef<SqlRow[] | undefined>;
  /** Why it failed, with the place in the editor's text where DuckDB gives one. */
  readonly error: Signal<SqlEditorError | undefined>;
  /** Whether the result was cut at the limit, or happens to be exactly that long. */
  readonly limited: Signal<boolean>;
  /** Runs SQL, also when it is the same as before. Blank text does nothing. */
  run(request: SqlRunRequest | string): void;
}

/** A statement as it goes to DuckDB. */
interface Step {
  readonly statement: SqlStatement;
  readonly query: SqlQuery;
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
 * of the last one. A newer `run()` replaces one that only reads; one that writes finishes first.
 * A transaction must end in the text that begins it, or it is rolled back, as the whole page
 * shares the connection.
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
  const duckdb = injector.get(DuckDB);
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
        const limited = i === last && statement.reads && max !== undefined;
        const text = limited ? limitRows(statement, max) : statement.text;
        return { statement, limited, query: toSqlQuery(text) };
      }),
    };
  });

  /** The run before, which a new one waits for. */
  let last: Promise<unknown> = Promise.resolve();

  const start = ({ steps }: Plan, signal?: AbortSignal): Promise<SqlRow[]> => {
    const result = last.then(() => {
      signal?.throwIfAborted();
      return execute(duckdb, steps, signal);
    });
    last = result.catch(() => undefined);
    return result;
  };

  /**
   * What `run()` started itself, as it writes: the resource never loads one that a newer run
   * replaces first, and stopping between two writes would leave the work half done. In both
   * cases nothing would say so.
   */
  const writing = new WeakMap<Plan, Promise<SqlRow[]>>();

  const rows = resource({
    params: () => plan(),
    loader: ({ params, abortSignal }) => {
      const started = writing.get(params);
      // Once only, as reload() runs it again.
      writing.delete(params);
      return started ?? start(params, params.reads ? abortSignal : undefined);
    },
    injector,
    debugName: 'sqlRunner',
  });

  const error = computed<SqlEditorError | undefined>(() => {
    const thrown = rows.error();
    if (!thrown) return undefined;
    // The message ends with the line of the SQL that ran, which may have a limit around it.
    const message = thrown.message.split('\n\nLINE ')[0];
    if (!(thrown instanceof SqlQueryError) || thrown.position === undefined) {
      return { message };
    }
    const current = plan();
    const step = current?.steps.find(({ query }) => query === thrown.query);
    if (!current || !step) return { message };
    const { statement, limited } = step;
    const position = limited
      ? withoutLimit(statement, thrown.position)
      : thrown.position;
    return {
      message:
        limited && position === statement.text.length
          ? withoutLimitBracket(statement, message)
          : message,
      position: current.from + statement.from + position,
    };
  });

  const limited = computed(() => {
    // First, as a limit that is not valid makes plan() throw what rows.error() holds.
    if (!rows.hasValue()) return false;
    const current = plan();
    return (
      current?.limit !== undefined &&
      !!current.steps.at(-1)?.limited &&
      rows.value().length >= current.limit
    );
  });

  return {
    rows,
    error,
    limited,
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
  };
}

/**
 * Runs the statements up to the first that fails, and gives the rows of the last one. Queries of
 * the app wait until it is done, or they would be part of a transaction in the text.
 */
function execute(
  duckdb: DuckDB,
  steps: readonly Step[],
  signal: AbortSignal | undefined,
): Promise<SqlRow[]> {
  return duckdb.exclusively((query) => runSteps(query, steps), { signal });
}

async function runSteps(
  run: (query: SqlQuery) => Promise<SqlRow[]>,
  steps: readonly Step[],
): Promise<SqlRow[]> {
  let result: SqlRow[] = [];
  let began = false;
  let open = false;
  try {
    // One by one: DuckDB-WASM returns the rows of the first of several statements.
    for (const { query, statement } of steps) {
      result = await run(query);
      began ||= statement.begins;
    }
  } finally {
    // Only after a BEGIN of our own: another transaction is the app's. When the text has ended
    // it already, there is nothing to roll back, and DuckDB rejects.
    if (began) {
      open = await run(toSqlQuery('ROLLBACK')).then(
        () => true,
        () => false,
      );
    }
  }
  if (open) {
    throw new Error(
      'The transaction was rolled back, as it had no COMMIT. Run BEGIN and COMMIT together.',
    );
  }
  return result;
}
