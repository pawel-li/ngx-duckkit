import {
  ArrowTable,
  DUCKKIT_ERROR_CODE,
  DuckDB,
  DuckkitError,
  QueryOptions,
  SqlColumn,
  SqlQuery,
  SqlQueryError,
  SqlRow,
  isDuckkitError,
  sqlIdentifier,
  tableToColumns,
  tableToRows,
} from 'ngx-duckkit';
import { SqlStatement } from './statements';

/** A `SET` or `RESET` that does not say for which connections. */
const PLAIN_SET =
  /^(?:re)?set(?=\s+(?!session\b|local\b|global\b|variable\b))/i;

/** A statement that gives rows only with `RETURNING`. */
const WRITE = /^(?:create|insert|update|delete|merge|copy)\b/i;

/** The type of a column of an ENUM, and not of a list of them. */
const ENUM = /^ENUM\(.*\)$/s;

/** The rows of a statement with their columns, which are there also without rows. */
export interface StatementResult {
  readonly rows: SqlRow[];
  readonly columns: readonly SqlColumn[];
}

/** A started DuckDB, with the connection that the queries of the app run on. */
type Session = Parameters<Parameters<DuckDB['withSession']>[2]>[0];
type Connection = Session['connection'];

/** How to run a statement. */
export interface RunOptions {
  /** Stops it, where that is possible. */
  readonly signal?: AbortSignal | undefined;
  /** How long DuckDB may take for it, in milliseconds. Then it is stopped too, with an error. */
  readonly timeout?: number | undefined;
  /** Called when DuckDB has started and is about to get the statement. */
  readonly onStart?: (() => void) | undefined;
  /** Called with the error at the end of the `timeout`, as DuckDB may need longer to stop. */
  readonly onTimeout?: ((error: Error) => void) | undefined;
}

interface Opened {
  readonly session: Session;
  readonly connection: Connection;
  /** Whether it ran a `BEGIN`, until a statement finds that the transaction has ended. */
  mayHaveBegun: boolean;
}

/**
 * A connection apart from the app's, for SQL that a person writes: its transactions, `USE`,
 * `SET` and temporary tables are its own, and the app's queries run in between the steps of a
 * long one. It starts with the settings of the app's connection. A setting that DuckDB has only
 * once, such as `threads`, still changes for all.
 *
 * It opens with the first statement, and another one opens when DuckDB has started again.
 */
export class SeparateConnection {
  readonly #duckdb: DuckDB;
  #opened: Opened | undefined;
  /** Settles when DuckDB is done with the last statement, also when `run()` has given up. */
  #last: Promise<unknown> = Promise.resolve();

  constructor(duckdb: DuckDB) {
    this.#duckdb = duckdb;
  }

  /**
   * Runs `query`, which is the statement as it is or with a limit around it. One at a time: it
   * settles once DuckDB is done, and the next has to wait for that.
   *
   * The signal and the timeout also stop the query in the worker, except one that cannot run in
   * steps, such as with `RETURNING`, with an ENUM inside a list, or in a transaction.
   */
  run(
    statement: SqlStatement,
    query: SqlQuery,
    { signal, timeout, onStart, onTimeout }: RunOptions = {},
  ): Promise<StatementResult> {
    let ran: Session | undefined;
    const running = this.#duckdb.withSession<StatementResult>(
      query,
      signal,
      (session, begin, _, limit) => {
        ran = session;
        const begun = () => {
          begin();
          onStart?.();
        };
        const done = new AbortController();
        const stop = limit
          ? firstOf(signal, limit.signal, done.signal)
          : signal;
        const result = this.#run(
          session,
          begun,
          statement,
          query,
          stop,
        ).finally(() => done.abort());
        this.#last = result.catch(() => undefined);
        return result;
      },
      timeout,
    );
    return running.catch(async (error: unknown) => {
      if (
        isDuckkitError(error) &&
        error.code === DUCKKIT_ERROR_CODE.QUERY_TIMEOUT
      ) {
        onTimeout?.(error);
        // Without its worker, DuckDB may never say that it is done.
        const wait = new AbortController();
        try {
          const ends = ran
            ? [ran.failure, ran.destroyed].map((s) =>
                untilAborted(s, wait.signal),
              )
            : [];
          await Promise.race([this.#last, ...ends]);
        } finally {
          wait.abort();
        }
      }
      throw error;
    });
  }

  /** Whether a usable connection is currently open. */
  get hasConnection(): boolean {
    const opened = this.#opened;
    return (
      opened !== undefined &&
      !opened.session.failure.aborted &&
      !opened.session.destroyed.aborted
    );
  }

  /**
   * Writes the rows of `query` to a file using this connection, so temporary tables created in
   * the session are visible.
   */
  toFile(
    query: SqlQuery,
    name: string,
    { signal, timeout }: Pick<QueryOptions, 'signal' | 'timeout'> = {},
  ): Promise<File> {
    return this.#duckdb.withSession<File>(
      query,
      signal,
      (session, begin, watch, limit) => {
        const result = this.#open(session).then((opened) => {
          begin();
          return this.#duckdb.writeToFile(
            session.db,
            opened.connection,
            query,
            name,
            [signal, session.failure, session.destroyed],
            watch,
            limit,
          );
        });
        this.#last = result.catch(() => undefined);
        return result;
      },
      timeout,
    );
  }

  /**
   * Runs a read-only schema query on this connection if it is open; returns `undefined` if no
   * usable connection is open yet.
   */
  async readSchema(
    query: SqlQuery,
    signal?: AbortSignal,
  ): Promise<readonly SqlRow[] | undefined> {
    signal?.throwIfAborted();
    const opened = this.#opened;
    if (
      !opened ||
      opened.session.failure.aborted ||
      opened.session.destroyed.aborted
    ) {
      return undefined;
    }
    const { session, connection } = opened;
    const done = new AbortController();
    const stop = firstOf(session.failure, session.destroyed, done.signal);
    const reading = connection.query(query.text).then((table) => {
      signal?.throwIfAborted();
      return tableToRows(table, session.bigint);
    });
    this.#last = reading.catch(() => undefined);
    try {
      return await Promise.race([
        reading,
        untilAborted(stop, done.signal).then(() => {
          throw stop.reason;
        }),
      ]);
    } finally {
      done.abort();
    }
  }

  /** Closes it, once DuckDB is done with the last statement. That rolls back what is open. */
  async close(): Promise<void> {
    await this.#last;
    const opened = this.#opened;
    this.#opened = undefined;
    // Without its worker, DuckDB-WASM would write to the console that it cannot.
    if (opened && !opened.session.db.isDetached())
      await opened.connection.close();
  }

  async #run(
    session: Session,
    begun: () => void,
    statement: SqlStatement,
    query: SqlQuery,
    signal: AbortSignal | undefined,
  ): Promise<StatementResult> {
    const opened = await this.#open(session);
    begun();
    const tables = await runOn(opened, statement, query.text, signal).catch(
      (cause: unknown) => {
        signal?.throwIfAborted();
        throw new SqlQueryError(query, cause);
      },
    );
    signal?.throwIfAborted();
    const { bigint } = session;
    const [first] = tables;
    return {
      rows: tables.flatMap((table) => tableToRows(table, bigint)),
      // Each batch has the same ones.
      columns: first ? tableToColumns(first, bigint) : [],
    };
  }

  /** Gives the connection on a session: a new one when DuckDB has started again. */
  async #open(session: Session): Promise<Opened> {
    const last = this.#opened;
    if (last?.session === session) return last;
    this.#opened = undefined;
    if (last?.mayHaveBegun) {
      // What comes next would be saved at once, instead of with the COMMIT.
      const reason: DuckkitError = last.session.failure?.reason;
      throw new DuckkitError(
        reason.code,
        '[ngx-duckkit] DuckDB has started again since the last statement. A transaction that was open is gone, with all that it changed: begin it again.',
        { cause: reason },
      );
    }
    const connection = await connectLike(session);
    // This may come late, when the statement already runs on the next one.
    session.failure?.throwIfAborted();
    return (this.#opened = { session, connection, mayHaveBegun: false });
  }
}

/** Aborts with the first of two signals that does, for its reason. */
function firstOf(
  a: AbortSignal | undefined,
  b: AbortSignal,
  done: AbortSignal,
): AbortSignal {
  const first = new AbortController();
  for (const signal of [a, b]) {
    if (!signal) continue;
    if (signal.aborted) {
      first.abort(signal.reason);
      return first.signal;
    }
    signal.addEventListener('abort', () => first.abort(signal.reason), {
      once: true,
      signal: done,
    });
  }
  return first.signal;
}

function untilAborted(signal: AbortSignal, stop: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    signal.addEventListener('abort', () => resolve(), {
      once: true,
      signal: stop,
    });
  });
}

/** Opens a connection with the settings of the app's, such as the time zone or `USE` in `init`. */
async function connectLike({ db, connection }: Session): Promise<Connection> {
  const opened = await db.connect();
  const settings = async (of: Connection) =>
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

/**
 * Runs a statement for this connection alone. Settles only when DuckDB is done with it, also
 * after `signal` aborts.
 */
async function runOn(
  opened: Opened,
  statement: SqlStatement,
  text: string,
  signal: AbortSignal | undefined,
): Promise<readonly ArrowTable[]> {
  const { connection } = opened;
  if (await inTransaction(opened)) {
    // As it is: what follows tries things that may fail, and from DuckDB 2 on any error ends the
    // transaction, so that its COMMIT keeps nothing and does not say so.
    // Nor can it be stopped, once it runs.
    signal?.throwIfAborted();
    const tables = [await connection.query(text)];
    // Clear mayHaveBegun immediately if the statement ended the transaction (COMMIT/ROLLBACK/etc.).
    await inTransaction(opened);
    return tables;
  }
  let tables: readonly ArrowTable[] | undefined;
  const set = PLAIN_SET.exec(statement.code)?.[0];
  if (set !== undefined) {
    // A plain SET changes some settings, such as `default_null_order`, for every connection.
    const session = `${set} SESSION${text.slice(set.length)}`;
    try {
      tables = [await connection.query(session)];
    } catch {
      // It has no value per connection, as `threads`, or it is wrong: then this says how.
    }
  } else {
    const streamed = await toStreamed(connection, statement, text);
    try {
      if (streamed) tables = await stream(connection, streamed, signal);
    } catch (error) {
      // Streaming reports these in another shape. What does not parse has not run.
      const parsed = !(error as Error).message?.startsWith(
        '{"exception_type":"Parser"',
      );
      if (parsed && streamed === text) throw error;
    }
  }
  if (!tables) {
    // Not what was just cancelled, nor what nobody waits for: this one cannot be stopped.
    signal?.throwIfAborted();
    tables = [await connection.query(text)];
  }
  if (statement.begins) opened.mayHaveBegun = true;
  return tables;
}

async function inTransaction(opened: Opened): Promise<boolean> {
  if (!opened.mayHaveBegun) return false;
  // Outside a transaction, each query has one of its own.
  const id = async () =>
    tableToRows(
      await opened.connection.query('SELECT txid_current() AS id'),
    )[0]?.['id'];
  try {
    if ((await id()) === (await id())) return true;
  } catch {
    // Only a transaction that failed does not answer.
    return true;
  }
  opened.mayHaveBegun = false;
  return false;
}

/**
 * The text to stream for the result that `query()` gives, if there is one. DuckDB-WASM leaves out
 * the values of an ENUM when it streams, so those are read as text, which they become anyway.
 */
async function toStreamed(
  connection: Connection,
  { code, reads }: SqlStatement,
  text: string,
): Promise<string | undefined> {
  if (WRITE.test(code)) return /\breturning\b/i.test(code) ? undefined : text;
  try {
    const columns = tableToRows(await connection.query(`DESCRIBE ${text}`)) as {
      column_name: string;
      column_type: string;
    }[];
    const enums = columns.filter((it) => it.column_type.includes('ENUM('));
    if (enums.length === 0) return text;
    // Not one inside a list or a struct, nor text that is no query, such as a table's name.
    if (!reads || enums.some((it) => !ENUM.test(it.column_type)))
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
  connection: Connection,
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
