import { TestBed } from '@angular/core/testing';
import {
  nodeDuckDB,
  startBlockingDuckDB,
  startWorkerDuckDB,
  workerFailure,
} from '@ngx-duckkit/testing';
import {
  DUCKKIT_ERROR_CODE,
  DuckDB,
  DuckDBOptions,
  DuckkitError,
  provideDuckDB,
  sql,
  tableToColumns,
  toSqlQuery,
} from 'ngx-duckkit';
import { SeparateConnection } from './connection';
import { splitStatements } from './statements';

// Some of the tests run queries that take seconds on a busy machine.
vi.setConfig({ testTimeout: 30_000 });

describe('SeparateConnection', () => {
  let blocking: Awaited<ReturnType<typeof startBlockingDuckDB>>;
  beforeAll(async () => {
    blocking = await startBlockingDuckDB();
  });

  function setup(options: DuckDBOptions = {}) {
    const { db, calls } = nodeDuckDB(blocking);
    TestBed.configureTestingModule({
      providers: [provideDuckDB({ instantiate: async () => db, ...options })],
    });
    const duckdb = TestBed.inject(DuckDB);
    const separate = new SeparateConnection(duckdb);
    const run = (text: string, signal?: AbortSignal, timeout?: number) => {
      const [statement] = splitStatements(text);
      const query = toSqlQuery(statement.text);
      return separate.run(statement, query, { signal, timeout });
    };
    return { duckdb, calls, separate, run };
  }

  it('also streams an ENUM', async () => {
    const { run, calls } = setup();
    await expect(run(`SELECT 'a'::ENUM('a', 'b') AS e`)).resolves.toEqual({
      rows: [{ e: 'a' }],
      columns: [{ name: 'e', type: 'string' }],
    });
    expect(calls.queries.at(-1)).toContain('::VARCHAR');
  });

  it('gives the same rows and errors as query(), and the columns', async () => {
    const { duckdb, run } = setup();
    const texts = [
      `SELECT i, i::DECIMAL(10, 2) / 4 AS d, 'x' || i AS s, (CASE WHEN i % 2 = 0 THEN 'a' ELSE 'b' END)::ENUM('a', 'b') AS e, [i] AS l FROM range(5000) t(i)`,
      `SELECT 1 AS a WHERE false`,
      `SET threads = 1`,
      `CREATE OR REPLACE TABLE enums (e ENUM('a', 'b'))`,
      `INSERT INTO enums VALUES ('a') RETURNING e`,
      `/* read */ FROM enums -- all`,
      `SELECT e AS "it""s", [e] AS l FROM enums`,
      `SELECT e, 1 AS n FROM enums ORDER BY e DESC`,
      `EXPLAIN SELECT 1`,
      `SUMMARIZE enums`,
    ];
    for (const text of texts) {
      const { rows, columns } = await run(text);
      expect(rows).toEqual(await duckdb.query(toSqlQuery(text)));
      // Those that the app's connection gives without streaming.
      const table = await (await duckdb.connection()).query(text);
      expect(columns).toEqual(tableToColumns(table));
    }
    for (const text of [
      'SELECT nope FROM range(1)',
      `SELECT error('late')`,
      `SELECT 1 +`,
      `CREATE TABLE (`,
      `SET nope = 1`,
      'SELECT 1 AS a, 2 AS a WHERE false',
    ]) {
      const thrown = (running: Promise<unknown>) =>
        running.then(
          () => undefined,
          ({ name, code, message, position, query }) => ({
            name,
            code,
            message,
            position,
            query,
          }),
        );
      const error = await thrown(run(text));
      expect(error).toMatchObject({ query: { text } });
      expect(error).toEqual(await thrown(duckdb.query(toSqlQuery(text))));
    }
  });

  it('is not misled by what is in a string or a comment', async () => {
    const { run, calls } = setup();
    await run('CREATE OR REPLACE TABLE notes (note VARCHAR)');
    const before = calls.queries.length;
    // Not a RETURNING, nor the start of a transaction, so both are streamed.
    await run(`INSERT INTO notes VALUES ('begin; returning') -- returning`);
    await run('FROM notes');
    expect(calls.queries.slice(before)).toEqual([
      `INSERT INTO notes VALUES ('begin; returning')`,
      'DESCRIBE FROM notes',
      'FROM notes',
    ]);
    await run(`SET /* session */ default_null_order = 'nulls_first'`);
    expect(calls.queries.at(-1)).toBe(
      `SET SESSION /* session */ default_null_order = 'nulls_first'`,
    );
  });

  it('follows the bigint option in the columns too', async () => {
    const { run } = setup({ bigint: 'bigint' });
    for (const text of [`SELECT 1::BIGINT AS n`, `CALL range(1, 2)`]) {
      const { rows, columns } = await run(text);
      expect(columns[0].type).toBe('bigint');
      expect(typeof rows[0][columns[0].name]).toBe('bigint');
    }
  });

  it('tries nothing in a transaction, which an error ends from DuckDB 2 on', async () => {
    const { duckdb, run, calls } = setup();
    await run('CREATE OR REPLACE TABLE kept (i INTEGER)');
    await run('BEGIN');
    await run('INSERT INTO kept VALUES (1)');
    const before = calls.queries.length;
    const texts = [
      'SET threads = 1',
      'CALL range(1)',
      'WITH x AS (SELECT 2) INSERT INTO kept FROM x',
      'COMMIT',
    ];
    for (const text of texts) await run(text);
    const sent = calls.queries
      .slice(before)
      .filter((text) => !text.includes('txid_current'));
    expect(sent).toEqual(texts);

    // Seen by the app, and streamed again once the transaction has ended.
    expect(await duckdb.query(sql`FROM kept`)).toHaveLength(2);
    expect((await run('FROM kept')).rows).toHaveLength(2);
    expect(calls.queries).toContain('DESCRIBE FROM kept');
  });

  it('gives the error of a query in a transaction, and not that it was aborted', async () => {
    const { duckdb, run } = setup();
    await run('BEGIN');
    for (const text of ['SELECT nope', 'SELEC 1']) {
      const [apart, shared] = await Promise.allSettled([
        run(text),
        duckdb.query(toSqlQuery(text)),
      ]);
      expect(apart.status).toBe('rejected');
      expect(apart).toEqual(shared);
      await run('ROLLBACK');
      await run('START TRANSACTION');
    }
    await run('ROLLBACK');
  });

  it('starts with the settings of init, and opens only once', async () => {
    const { run, calls } = setup({
      init: ({ connection }) =>
        connection.query(`
          CREATE SCHEMA IF NOT EXISTS "it's";
          SET search_path = 'it''s';
          SET default_collation = 'NOCASE'`),
    });
    expect(calls.connects).toBe(0);
    const text = `SELECT current_schema() AS s, 'a' = 'A' AS same`;
    await expect(run(text)).resolves.toMatchObject({
      rows: [{ s: "it's", same: true }],
    });
    await run(text);
    expect(calls.connects).toBe(2);
  });

  describe('when DuckDB starts again', () => {
    /** Two databases. The second starts once the first has failed. */
    function setupTwo() {
      const first = nodeDuckDB(blocking);
      const second = nodeDuckDB(blocking);
      const starts = [first.db, second.db];
      const failure = workerFailure(first.db);
      return {
        ...setup({ instantiate: async () => starts.shift() ?? second.db }),
        first,
        second,
        crash: () => failure.abort(new Error('crash')),
        closeTab: () =>
          failure.abort(
            new DuckkitError(DUCKKIT_ERROR_CODE.TAB_CLOSED, 'The tab closed.'),
          ),
      };
    }

    it('opens another connection', async () => {
      const { run, crash, second } = setupTwo();
      await run('SELECT 1 AS a');
      crash();
      await expect(run('SELECT 2 AS a')).resolves.toMatchObject({
        rows: [{ a: 2 }],
      });
      expect(second.calls.connects).toBe(2);
    });

    it('says once that a transaction is gone', async () => {
      const { run, closeTab } = setupTwo();
      await run('CREATE OR REPLACE TABLE pond (name VARCHAR)');
      await run('BEGIN');
      closeTab();
      await expect(
        run(`INSERT INTO pond VALUES ('coot')`),
      ).rejects.toMatchObject({
        code: 'tab-closed',
        message: expect.stringContaining('begin it again'),
        cause: expect.objectContaining({ message: 'The tab closed.' }),
      });
      await run(`INSERT INTO pond VALUES ('swan')`);
      await expect(run('FROM pond')).resolves.toMatchObject({
        rows: [{ name: 'swan' }],
      });
    });

    it('does not claim a transaction is gone after a syntax-invalid BEGIN', async () => {
      const { run, closeTab } = setupTwo();
      await expect(run('BEGIN INVALID')).rejects.toThrow();
      closeTab();
      await expect(run('SELECT 1 AS a')).resolves.toMatchObject({
        rows: [{ a: 1 }],
      });
    });

    it.each(['COMMIT', 'ROLLBACK'])(
      'does not claim a transaction is gone after BEGIN and %s',
      async (end) => {
        const { run, closeTab } = setupTwo();
        await run('BEGIN');
        await run(end);
        closeTab();
        await expect(run('SELECT 1 AS a')).resolves.toMatchObject({
          rows: [{ a: 1 }],
        });
      },
    );

    it.each([
      ['runs what was under way again, if it only reads', 'SELECT 1 AS a', 1],
      [
        'does not run a write again, as it may be done',
        'INSERT INTO pond VALUES (1)',
        0,
      ],
    ])('%s', async (_, text, again) => {
      const { run, closeTab, first, second } = setupTwo();
      // The first one takes the statement, and does not get to answer.
      const { connect } = first.db;
      const send = vi.fn(() => new Promise<never>(() => undefined));
      first.db.connect = async () => Object.assign(await connect(), { send });

      const running = run(text);
      running.catch(() => undefined);
      await vi.waitFor(() => expect(send).toHaveBeenCalled());
      closeTab();
      if (again)
        await expect(running).resolves.toMatchObject({ rows: [{ a: 1 }] });
      else await expect(running).rejects.toThrow('The tab closed.');
      await run('SELECT 2 AS a');
      expect(second.calls.queries.filter((it) => it === text)).toHaveLength(
        again,
      );
    });
  });

  describe('in a worker', () => {
    /**
     * Hours of work, for a test that ends in seconds. Not a join of two ranges: on a slow machine
     * DuckDB now and then runs one in a single step, and reads no message to stop until its end.
     */
    const ENDLESS = 'SELECT sum(sqrt(i)) AS s FROM range(9000000000000) r(i)';

    let db: Awaited<ReturnType<typeof startWorkerDuckDB>>;
    beforeEach(async () => {
      db = await startWorkerDuckDB();
    });
    afterEach(() => db.terminate());

    type Run = ReturnType<typeof setup>['run'];

    /** Starts a statement, and waits until DuckDB has it. `done` says whether it has ended. */
    async function begin(run: Run, text: string) {
      let done = false;
      const note = async (answer: Promise<Uint8Array | null>) => {
        const result = await answer;
        done ||= result !== null;
        return result;
      };
      const start = db.startPendingQuery.bind(db);
      const poll = db.pollPendingQuery.bind(db);
      const begun = new Promise<void>((resolve) => {
        vi.spyOn(db, 'startPendingQuery').mockImplementation((...sent) => {
          resolve();
          return note(start(...sent));
        });
      });
      vi.spyOn(db, 'pollPendingQuery').mockImplementation((id) =>
        note(poll(id)),
      );
      const controller = new AbortController();
      const running = run(text, controller.signal);
      running.catch(() => undefined);
      await begun;
      return {
        running,
        done: () => done,
        abort: () => controller.abort(new Error('stop')),
      };
    }

    it('stops a statement that is aborted, and settles once it has', async () => {
      const { run } = setup({ instantiate: async () => db });
      for (const text of [
        ENDLESS,
        // Not the text as it is, which must not run after all.
        `SELECT 'a'::ENUM('a') AS e, s FROM (${ENDLESS})`,
      ]) {
        const { running, abort, done } = await begin(run, text);
        const cancel = db.cancelPendingQuery.bind(db);
        let stopped = false;
        vi.spyOn(db, 'cancelPendingQuery').mockImplementation(
          async (id) => (stopped = await cancel(id)),
        );
        const sent = vi.spyOn(db, 'runQuery');
        abort();
        await expect(running).rejects.toThrow('stop');
        expect(stopped).toBe(true);
        expect(done()).toBe(false);
        expect(sent).not.toHaveBeenCalled();
        vi.restoreAllMocks();

        await expect(run('SELECT 42 AS a')).resolves.toMatchObject({
          rows: [{ a: 42 }],
        });
      }
    });

    it('stops a statement at its timeout, and undoes what it wrote', async () => {
      const { run } = setup({ instantiate: async () => db });
      await run('CREATE TABLE t AS SELECT 1::DOUBLE AS a');
      const cancel = vi.spyOn(db, 'cancelPendingQuery');
      // Not a CREATE TABLE … AS: now and then DuckDB runs one in a single step, and reads no message
      // to stop until its end.
      for (const text of [ENDLESS, `INSERT INTO t ${ENDLESS}`]) {
        await expect(run(text, undefined, 100)).rejects.toMatchObject({
          code: 'query-timeout',
        });
        await expect(cancel.mock.results.at(-1)?.value).resolves.toBe(true);
      }
      expect(cancel).toHaveBeenCalledTimes(2);
      await expect(run('FROM t')).resolves.toMatchObject({ rows: [{ a: 1 }] });
    });

    it('says at once that the time is over, and settles once DuckDB is done', async () => {
      const { run, separate } = setup({ instantiate: async () => db });
      await run('CREATE TABLE t AS SELECT 1::DOUBLE AS a');
      await run('BEGIN');
      const runQuery = db.runQuery.bind(db);
      const ended = vi.fn();
      vi.spyOn(db, 'runQuery').mockImplementation(async (id, text) => {
        const result = await runQuery(id, text);
        if (text.includes('range')) ended();
        return result;
      });
      const [statement] = splitStatements(
        'INSERT INTO t SELECT sum(sqrt(i)) FROM range(60000000) r(i)',
      );
      const query = toSqlQuery(statement.text);
      const onTimeout = vi.fn(() => expect(ended).not.toHaveBeenCalled());
      await expect(
        separate.run(statement, query, { timeout: 50, onTimeout }),
      ).rejects.toMatchObject({ code: 'query-timeout' });
      expect(onTimeout).toHaveBeenCalledTimes(1);
      expect(ended).toHaveBeenCalledTimes(1);
      await expect(run('FROM t')).resolves.toMatchObject({
        rows: [{ a: 1 }, {}],
      });
    });

    it('does not wait for a worker that is ended after the timeout', async () => {
      const starts = [db, nodeDuckDB(blocking).db];
      const { duckdb, run, separate } = setup({
        instantiate: async () => starts.shift() ?? expect.unreachable(),
      });
      await run('BEGIN');
      const [statement] = splitStatements(ENDLESS);
      await expect(
        separate.run(statement, toSqlQuery(ENDLESS), {
          timeout: 50,
          onTimeout: () => {
            duckdb.restart();
            void db.terminate();
          },
        }),
      ).rejects.toMatchObject({ code: 'query-timeout' });
      // The transaction is gone, which it says once.
      await expect(run('SELECT 1 AS a')).rejects.toThrow('begin it again');
      await expect(run('SELECT 42 AS a')).resolves.toMatchObject({
        rows: [{ a: 42 }],
      });
    });

    it('settles at the end of one that it fails to stop', async () => {
      const { run } = setup({ instantiate: async () => db });
      const cancel = vi
        .spyOn(db, 'cancelPendingQuery')
        .mockRejectedValue(new Error('no'));
      const { running, abort, done } = await begin(run, 'FROM range(9)');
      abort();
      await expect(running).rejects.toThrow('stop');
      expect(done()).toBe(true);
      expect(cancel).toHaveBeenCalledTimes(1);
      await expect(run('SELECT 42 AS a')).resolves.toMatchObject({
        rows: [{ a: 42 }],
      });
    });

    it('leaves the rows that it has not read yet', async () => {
      const { run } = setup({ instantiate: async () => db });
      const controller = new AbortController();
      const fetch = db.fetchQueryResults.bind(db);
      const spy = vi.spyOn(db, 'fetchQueryResults').mockImplementation((id) => {
        controller.abort(new Error('stop'));
        return fetch(id);
      });
      await expect(
        run('FROM range(1000000)', controller.signal),
      ).rejects.toThrow('stop');
      await expect(run('SELECT 42 AS a')).resolves.toMatchObject({
        rows: [{ a: 42 }],
      });
      // Of about 500, and two for the second statement.
      expect(spy.mock.calls.length).toBeLessThan(10);
    });

    it('leaves one in a transaction to its end, and the transaction as it is', async () => {
      const { run } = setup({ instantiate: async () => db });
      await run('CREATE TABLE t AS SELECT 1 AS a');
      await run('BEGIN');
      await run('INSERT INTO t VALUES (2)');

      const cancel = vi.spyOn(db, 'cancelPendingQuery');
      const controller = new AbortController();
      const send = db.runQuery.bind(db);
      const insert = 'INSERT INTO t VALUES (3)';
      vi.spyOn(db, 'runQuery').mockImplementation((id, text) => {
        const answer = send(id, text);
        if (text === insert) controller.abort(new Error('stop'));
        return answer;
      });
      await expect(run(insert, controller.signal)).rejects.toThrow('stop');

      await expect(run('FROM t')).resolves.toMatchObject({
        rows: [{ a: 1 }, { a: 2 }, { a: 3 }],
      });
      expect(cancel).not.toHaveBeenCalled();
      await run('ROLLBACK');
      await expect(run('FROM t')).resolves.toMatchObject({ rows: [{ a: 1 }] });
    });

    it('goes on in a new worker when this one dies while it stops', async () => {
      const failure = workerFailure(db);
      const starts = [db, nodeDuckDB(blocking).db];
      const { run } = setup({
        instantiate: async () => starts.shift() ?? expect.unreachable(),
      });
      const { running, abort } = await begin(run, ENDLESS);
      await db.terminate();
      abort();
      failure.abort(new Error('crash'));
      await expect(running).rejects.toThrow('crash');
      await expect(run('SELECT 42 AS a')).resolves.toMatchObject({
        rows: [{ a: 42 }],
      });
    });

    it('closes once DuckDB is done, also when the app is gone', async () => {
      const { run, separate } = setup({ instantiate: async () => db });
      const { running, done } = await begin(run, 'FROM range(9)');
      TestBed.resetTestingModule();
      await expect(running).rejects.toThrow('destroyed');
      expect(done()).toBe(false);

      const disconnect = vi.spyOn(db, 'disconnect');
      await separate.close();
      expect(done()).toBe(true);
      expect(disconnect).toHaveBeenCalledTimes(1);
    });

    it('does not close, nor complain, once the worker has ended', async () => {
      const { run, separate } = setup({ instantiate: async () => db });
      await run('SELECT 1 AS a');
      const complain = vi.spyOn(console, 'error');
      await db.terminate();
      await separate.close();
      expect(complain).not.toHaveBeenCalled();
    });
  });

  it('rolls back what is open when it closes', async () => {
    const { duckdb, run, separate, calls } = setup();
    await run('CREATE OR REPLACE TABLE pond (name VARCHAR)');
    await run('BEGIN');
    await run(`INSERT INTO pond VALUES ('duck')`);
    await separate.close();
    expect(calls.closedConnections).toBe(1);
    await expect(duckdb.query(sql`FROM pond`)).resolves.toEqual([]);
  });

  it('removes abort listeners from session and caller signals after repeated timeouts', async () => {
    const { duckdb, run } = setup();
    const withSession = duckdb.withSession.bind(duckdb);
    let sessionSignals:
      | { failure: AbortSignal; destroyed: AbortSignal }
      | undefined;
    const counts = new Map<AbortSignal, number>();
    const track = (signal: AbortSignal) => {
      if (counts.has(signal)) return;
      counts.set(signal, 0);
      const add = signal.addEventListener.bind(signal);
      const remove = signal.removeEventListener.bind(signal);
      vi.spyOn(signal, 'addEventListener').mockImplementation(
        (type, listener, options) => {
          if (type === 'abort') {
            counts.set(signal, (counts.get(signal) ?? 0) + 1);
            const cleanup =
              typeof options === 'object' ? options?.signal : undefined;
            cleanup?.addEventListener(
              'abort',
              () => counts.set(signal, (counts.get(signal) ?? 0) - 1),
              { once: true },
            );
          }
          return add(type, listener, options);
        },
      );
      vi.spyOn(signal, 'removeEventListener').mockImplementation(
        (type, listener, options) => {
          if (type === 'abort')
            counts.set(signal, Math.max(0, (counts.get(signal) ?? 0) - 1));
          return remove(type, listener, options);
        },
      );
    };
    const caller = new AbortController();
    track(caller.signal);
    vi.spyOn(duckdb, 'withSession').mockImplementation(
      (query, signal, task, timeout) =>
        withSession(
          query,
          signal,
          (session, begun, watch, limit) => {
            if (!sessionSignals) {
              sessionSignals = {
                failure: session.failure,
                destroyed: session.destroyed,
              };
              track(session.failure);
              track(session.destroyed);
            }
            return task(session, begun, watch, limit);
          },
          timeout,
        ),
    );

    const db = await duckdb.database();
    let release!: () => void;
    const connect = db.connect.bind(db);
    db.connect = async () => {
      const conn = await connect();
      const origSend = conn.send.bind(conn);
      conn.send = async (text: string, allowStreamResult?: boolean) => {
        if (text === 'SELECT 42 AS slow')
          await new Promise<void>((resolve) => (release = resolve));
        return origSend(text, allowStreamResult);
      };
      return conn;
    };

    for (let i = 0; i < 3; i++) {
      release = undefined as unknown as () => void;
      const pending = run('SELECT 42 AS slow', caller.signal, 25);
      await vi.waitUntil(() => release !== undefined);
      await new Promise((resolve) => setTimeout(resolve, 40));
      release();
      await expect(pending).rejects.toMatchObject({ code: 'query-timeout' });
      await run('SELECT 1 AS ok');
    }
    expect(sessionSignals).toBeDefined();
    expect(counts.get(caller.signal)).toBe(0);
    expect(counts.get(sessionSignals!.failure)).toBe(0);
    expect(counts.get(sessionSignals!.destroyed)).toBe(0);
  });
});
