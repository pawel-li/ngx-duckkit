import { TestBed } from '@angular/core/testing';
import type { AsyncDuckDB, DuckDBConfig } from '@duckdb/duckdb-wasm';
import {
  nodeDuckDB,
  startBlockingDuckDB,
  workerFailure,
} from '../../../testing/node-duckdb';
import { DuckkitError } from '../../core/errors/errors';
import { sql, toSqlQuery } from '../../core/sql/sql';
import { SqlQueryError } from '../errors/errors';
import { DuckDBTableFile } from '../files/types';
import { SIGN_OF_LIFE } from '../instantiate/constants';
import { ANSWER_LIMIT } from '../session/constants';
import { DuckDB, provideDuckDB } from './duckdb';
import { DuckDBOptions } from './types';

// Each test starts a DuckDB of its own to break, which takes seconds on a busy machine.
vi.setConfig({ testTimeout: 30_000 });

type Blocking = Awaited<ReturnType<typeof startBlockingDuckDB>>;

const TRAP = 'memory access out of bounds';
/** What Chromium says when an extension did not download, though DuckDB goes on. */
const NO_EXTENSION = 'table index is out of bounds';

describe('DuckDB that is broken', () => {
  /** Takes over from those that the tests break. */
  let working: Blocking;
  beforeAll(async () => {
    working = await startBlockingDuckDB();
  });
  afterEach(() => vi.useRealTimers());

  /** An app that gets `blocking` first, or a DuckDB of its own, and one that works after that. */
  async function setup(options: DuckDBOptions = {}, blocking?: Blocking) {
    const first = nodeDuckDB(blocking ?? (await startBlockingDuckDB()));
    const instantiate = vi
      .fn<() => Promise<AsyncDuckDB>>()
      .mockResolvedValueOnce(first.db)
      .mockResolvedValue(nodeDuckDB(working).db);
    const init = vi.fn(({ connection }) =>
      connection.query('CREATE OR REPLACE TABLE ducks AS SELECT 1 AS a'),
    );
    TestBed.configureTestingModule({
      providers: [provideDuckDB({ instantiate, init, ...options })],
    });
    const duckdb = TestBed.inject(DuckDB);
    await duckdb.database();
    return { ...first, duckdb, instantiate, init };
  }

  /** Has WebAssembly trap, with a value that is longer than its stack. Nobody tells the library. */
  async function breakIt(duckdb: DuckDB): Promise<void> {
    const connection = await duckdb.connection();
    const statement = await connection.prepare('SELECT ?::VARCHAR');
    const tooLong = 'x'.repeat(2_000_000);
    await expect(statement.query(tooLong)).rejects.toThrow(TRAP);
  }

  /** Has the next query fail as one that needs an extension which did not download. */
  async function failNext(duckdb: DuckDB): Promise<void> {
    const connection = await duckdb.connection();
    const { query } = connection;
    connection.query = async () => {
      connection.query = query;
      throw Object.assign(new Error(NO_EXTENSION), { name: 'RuntimeError' });
    };
  }

  const caught = (promise: Promise<unknown>) =>
    promise.then(
      () => expect.unreachable('It did not reject.'),
      (error: unknown) => error as DuckkitError,
    );

  it('rejects all that waits, and starts again with the next query', async () => {
    const { duckdb, calls, instantiate, init } = await setup();
    await breakIt(duckdb);
    expect(duckdb.status()).toBe('ready');
    calls.queries.length = 0;

    const running = caught(duckdb.query(sql`SELECT a FROM ducks`));
    const waiting = caught(duckdb.query(sql`SELECT 2`));
    // Asked for as soon as the first rejects, as a retry would be.
    const retried = running.then(() => duckdb.query(sql`SELECT a FROM ducks`));
    const error = await running;

    expect(error).toBeInstanceOf(DuckkitError);
    expect(error.code).toBe('worker-failed');
    expect(error.message).toBe(
      `[ngx-duckkit] The DuckDB worker failed: ${TRAP}`,
    );
    // It says which query, and what DuckDB-WASM threw.
    const cause = error.cause as SqlQueryError;
    expect(cause).toBeInstanceOf(SqlQueryError);
    expect(cause.query.text).toBe('SELECT a FROM ducks');
    expect(cause.cause).toMatchObject({ name: 'RuntimeError', message: TRAP });
    expect(await waiting).toBe(error);
    // The one that waited never got to it.
    expect(calls.queries).toEqual(['SELECT a FROM ducks', SIGN_OF_LIFE]);

    await expect(retried).resolves.toEqual([{ a: 1 }]);
    expect(duckdb.status()).toBe('ready');
    expect(duckdb.error()).toBeUndefined();
    expect(instantiate).toHaveBeenCalledTimes(2);
    expect(init).toHaveBeenCalledTimes(2);
  });

  it('is an error until the next query, and leaves the database of the app alone', async () => {
    const { duckdb, calls, instantiate } = await setup();
    await breakIt(duckdb);
    const error = await caught(duckdb.query(sql`SELECT 1`));
    expect(duckdb.status()).toBe('error');
    expect(duckdb.error()).toBe(error);
    expect(instantiate).toHaveBeenCalledTimes(1);
    expect(calls.terminated).toBe(false);
  });

  it('has a worker that the library started end', async () => {
    const { db, ...first } = nodeDuckDB(await startBlockingDuckDB());
    const worker = workerFailure(db);
    const { duckdb } = await setup({
      instantiate: vi
        .fn<() => Promise<AsyncDuckDB>>()
        .mockResolvedValueOnce(db)
        .mockResolvedValue(nodeDuckDB(working).db),
    });
    await breakIt(duckdb);
    expect(worker.signal.aborted).toBe(false);
    const error = await caught(duckdb.query(sql`SELECT 1`));
    // What instantiateDuckDB() ends the worker on.
    expect(worker.signal.reason).toBe(error);
    expect(first.calls.queries.at(-1)).toBe(SIGN_OF_LIFE);
  });

  const table = (): DuckDBTableFile => ({
    data: new TextEncoder().encode('a\n1\n'),
    format: 'csv',
  });

  it.each<[string, (duckdb: DuckDB) => Promise<unknown>]>([
    ['exec()', (duckdb) => duckdb.exec(sql`DELETE FROM ducks`)],
    ['a value', (duckdb) => duckdb.query(sql`SELECT ${1} AS a`)],
    ['toFile()', (it) => it.toFile(sql`FROM ducks`, 'a.csv')],
    ['refresh()', (duckdb) => duckdb.refresh('ponds')],
    [
      'SQL on a connection of its own, as that of the editor',
      (duckdb) =>
        duckdb.withSession(toSqlQuery('SELECT 3'), undefined, async ({ db }) =>
          db.connect().catch((cause) => {
            throw new SqlQueryError(toSqlQuery('SELECT 3'), cause);
          }),
        ),
    ],
  ])('is found out by %s', async (_, run) => {
    const { duckdb, init } = await setup({
      tables: { ponds: async () => table() },
    });
    await breakIt(duckdb);
    const error = await caught(run(duckdb));
    expect(error).toMatchObject({
      code: 'worker-failed',
      message: `[ngx-duckkit] The DuckDB worker failed: ${TRAP}`,
      cause: { message: TRAP },
    });
    expect(duckdb.error()).toBe(error);
    await expect(duckdb.query(sql`FROM ponds`)).resolves.toEqual([{ a: 1 }]);
    expect(init).toHaveBeenCalledTimes(2);
  });

  it('may have done the write that broke it, so those that show the table look again', async () => {
    const { duckdb } = await setup();
    await breakIt(duckdb);
    const write = caught(
      duckdb.exec(sql`DELETE FROM ducks`, { changes: ['ducks'] }),
    );
    expect(duckdb.tableVersion('ducks')).toBe(0);
    await write;
    expect(duckdb.tableVersion('ducks')).toBe(1);
  });

  it('shows in the FATAL errors of DuckDB too, after which it answers nothing', async () => {
    const { mkdtempSync, rmSync } = process.getBuiltinModule('fs');
    const { join } = process.getBuiltinModule('path');
    const { tmpdir } = process.getBuiltinModule('os');
    const folder = mkdtempSync(join(tmpdir(), 'ngx-duckkit-'));
    try {
      const blocking = await startBlockingDuckDB();
      (blocking as unknown as { open(config: DuckDBConfig): void }).open({
        path: join(folder, 'app.db'),
        accessMode: 3,
      });
      const { duckdb } = await setup({}, blocking);
      // As when the disk is full, or the browser takes the file away.
      await duckdb.exec(
        sql`SET GLOBAL debug_checkpoint_abort = 'before_header'`,
      );
      const error = await caught(duckdb.exec(sql`CHECKPOINT`));
      expect(error).toMatchObject({
        code: 'worker-failed',
        message: expect.stringMatching(/worker failed: FATAL Error: /),
        cause: { kind: 'FATAL', query: { text: 'CHECKPOINT' } },
      });
      await expect(duckdb.query(sql`FROM ducks`)).resolves.toEqual([{ a: 1 }]);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });

  describe('is not assumed', () => {
    it('after an error of DuckDB, which asks nothing', async () => {
      const { duckdb, calls } = await setup({}, working);
      const error = await caught(duckdb.query(sql`SELECT nope`));
      expect(error).toMatchObject({ code: 'query-failed', kind: 'Binder' });
      expect(calls.queries).not.toContain(SIGN_OF_LIFE);
    });

    it('after an extension that did not download, whose error looks the same', async () => {
      const { duckdb, calls, init } = await setup({}, working);
      await duckdb.exec(sql`INSERT INTO ducks VALUES (2)`);
      await failNext(duckdb);
      calls.queries.length = 0;

      const failed = caught(duckdb.query(sql`SELECT '{}'::JSON`));
      const next = duckdb.query(sql`SELECT count(*) AS n FROM ducks`);
      expect(await failed).toMatchObject({
        code: 'query-failed',
        message: expect.stringContaining(NO_EXTENSION),
      });
      // Nothing is lost.
      await expect(next).resolves.toEqual([{ n: 2 }]);
      expect(duckdb.status()).toBe('ready');
      expect(init).toHaveBeenCalledTimes(1);
      // DuckDB said that it works before the next one ran.
      expect(calls.queries).toEqual([
        SIGN_OF_LIFE,
        'SELECT count(*) AS n FROM ducks',
      ]);
    });

    it('after an error that DuckDB-WASM makes itself', async () => {
      const { duckdb, calls } = await setup({}, working);
      calls.queries.length = 0;
      const error = await caught(
        duckdb.withSession(
          toSqlQuery('SELECT ?'),
          undefined,
          async ({ connection }) => {
            const statement = await connection.prepare('SELECT ?');
            // It sends values as JSON.
            await statement.query(1n).catch((cause) => {
              throw new SqlQueryError(toSqlQuery('SELECT ?'), cause);
            });
          },
        ),
      );
      expect(error).toMatchObject({
        code: 'query-failed',
        message: expect.stringMatching(/BigInt/),
      });
      expect(calls.queries).toEqual([SIGN_OF_LIFE]);
      expect(duckdb.status()).toBe('ready');
    });

    it('in a transaction that DuckDB has given up, which refuses the question', async () => {
      const { duckdb, calls } = await setup({}, working);
      const write = sql`BEGIN; CREATE TABLE t (a INTEGER PRIMARY KEY); INSERT INTO t VALUES (1), (1)`;
      await expect(duckdb.exec(write)).rejects.toMatchObject({
        kind: 'Constraint',
      });
      await failNext(duckdb);
      expect(await caught(duckdb.query(sql`SELECT 1`))).toMatchObject({
        code: 'query-failed',
      });
      expect(calls.queries.at(-1)).toBe(SIGN_OF_LIFE);
      expect(duckdb.status()).toBe('ready');
      await duckdb.exec(sql`ROLLBACK`);
      await expect(duckdb.query(sql`SELECT 1 AS a`)).resolves.toEqual([
        { a: 1 },
      ]);
    });

    it('when the query was cancelled, which waits for no answer', async () => {
      const { duckdb } = await setup({}, working);
      const connection = await duckdb.connection();
      const { query } = connection;
      const never = new Promise<never>(() => undefined);
      connection.query = ((text: string) =>
        text === SIGN_OF_LIFE ? never : query(text)) as typeof query;
      const abort = new AbortController();
      const reason = new Error('Superseded');
      const pending = caught(
        duckdb.withSession(toSqlQuery('SELECT 1'), abort.signal, async () => {
          abort.abort(reason);
          throw abort.signal.reason;
        }),
      );
      expect(await pending).toBe(reason);
      connection.query = query;
    });

    it('when the answer takes long, as something else may run', async () => {
      const { duckdb } = await setup({}, working);
      const connection = await duckdb.connection();
      const { query } = connection;
      let answer: (error?: Error) => void = () => undefined;
      const asked = vi.fn();
      connection.query = ((text: string) => {
        if (text === 'SELECT 1 AS a')
          return Promise.reject(new Error(NO_EXTENSION));
        if (text !== SIGN_OF_LIFE) return query(text);
        asked();
        return new Promise<void>((resolve, reject) => {
          answer = (error) => (error ? reject(error) : resolve());
        });
      }) as typeof query;
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

      const settled = vi.fn();
      const failed = caught(duckdb.query(sql`SELECT 1 AS a`)).finally(settled);
      const next = duckdb.query(sql`SELECT a FROM ducks`);
      // Not with vi.waitFor(), which moves the timers.
      while (asked.mock.calls.length === 0)
        await new Promise((resolve) => setImmediate(resolve));
      await vi.advanceTimersByTimeAsync(ANSWER_LIMIT - 1);
      expect(settled).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      // The error goes to the caller, as if nobody had asked.
      expect(await failed).toMatchObject({ code: 'query-failed' });
      await expect(next).resolves.toEqual([{ a: 1 }]);
      expect(duckdb.status()).toBe('ready');

      // It counts also when it comes late.
      answer(new Error(TRAP));
      await vi.waitFor(() => expect(duckdb.status()).toBe('error'));
      expect(duckdb.error()).toMatchObject({ code: 'worker-failed' });
      connection.query = query;
    });
  });
});
