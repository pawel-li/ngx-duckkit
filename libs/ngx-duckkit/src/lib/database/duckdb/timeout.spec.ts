import { ApplicationRef, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import type { AsyncDuckDB } from '@duckdb/duckdb-wasm';
import {
  nodeDuckDB,
  startBlockingDuckDB,
  startWorkerDuckDB,
  workerFailure,
} from '../../../testing/node-duckdb';
import { textOf } from '../../../testing/files';
import { DuckkitError } from '../../core/errors/errors';
import { sql } from '../../core/sql/sql';
import { sqlResource } from '../../resource/sql-resource/sql-resource';
import { QueryLogEntry } from '../log/types';
import { DuckDB, provideDuckDB } from './duckdb';
import { DuckDBOptions } from './types';

// Some of the tests start DuckDB in a worker, which takes seconds on a busy machine.
vi.setConfig({ testTimeout: 30_000 });

const TIMED_OUT = {
  name: 'DuckkitError',
  code: 'query-timeout',
  message: '[ngx-duckkit] The query took longer than its timeout of 50 ms.',
};
const RESTARTED = {
  code: 'worker-failed',
  message: expect.stringContaining('DuckDB.restart() ended DuckDB'),
};

const caught = (promise: Promise<unknown>) =>
  promise.then(
    () => expect.unreachable('It did not reject.'),
    (error: unknown) => error as DuckkitError,
  );

describe('DuckDB that takes long', () => {
  let blocking: Awaited<ReturnType<typeof startBlockingDuckDB>>;
  beforeAll(async () => {
    blocking = await startBlockingDuckDB();
  });
  afterEach(() => vi.useRealTimers());

  /** Which statements DuckDB answers only once the test calls `goOn`. */
  let hold: RegExp | undefined;
  let goOn: () => void;
  let entries: QueryLogEntry[];
  beforeEach(() => {
    hold = undefined;
    goOn = () => expect.unreachable('Nothing is held.');
    entries = [];
  });

  /** A DuckDB that holds back its answers to what matches `hold`. */
  function slowDuckDB() {
    const node = nodeDuckDB(blocking);
    const connect = node.db.connect.bind(node.db);
    node.db.connect = async () => {
      const connection = await connect();
      const { query, prepare } = connection;
      const held = async (text: string) => {
        if (hold?.test(text))
          await new Promise<void>((resolve) => (goOn = resolve));
      };
      connection.query = (async (text: string) => {
        await held(text);
        return query(text);
      }) as typeof query;
      connection.prepare = (async (text: string) => {
        await held(text);
        return prepare(text);
      }) as typeof prepare;
      return connection;
    };
    return node;
  }

  const init: DuckDBOptions['init'] = ({ connection }) =>
    connection.query('CREATE OR REPLACE TABLE ducks AS SELECT 1 AS id');

  function setup(options: DuckDBOptions = {}) {
    const node = slowDuckDB();
    const instantiate = vi.fn(async () => node.db);
    TestBed.configureTestingModule({
      providers: [
        provideDuckDB({
          instantiate,
          init,
          log: (entry) => entries.push(entry),
          ...options,
        }),
      ],
    });
    return { ...node, instantiate, duckdb: TestBed.inject(DuckDB) };
  }

  /** Has the time of `setTimeout()` move only with the test, once DuckDB runs. */
  async function start(options?: DuckDBOptions) {
    const app = setup(options);
    await app.duckdb.database();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    return app;
  }

  const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);
  /** Lets go on what waits for nothing but promises. */
  const settle = () => pass(0);

  describe('timeout', () => {
    it.each<[string, (duckdb: DuckDB) => Promise<unknown>]>([
      ['query()', (it) => it.query(sql`FROM ducks`, { timeout: 50 })],
      [
        'query() with a value',
        (it) => it.query(sql`FROM ducks WHERE ${'a'} = 'a'`, { timeout: 50 }),
      ],
      [
        'query() with a parser',
        (it) => it.query(sql`FROM ducks`, (row) => row, { timeout: 50 }),
      ],
      ['queryArrow()', (it) => it.queryArrow(sql`FROM ducks`, { timeout: 50 })],
      ['exec()', (it) => it.exec(sql`DELETE FROM ducks`, { timeout: 50 })],
      [
        'toFile()',
        (it) => it.toFile(sql`FROM ducks`, 'a.csv', { timeout: 50 }),
      ],
    ])('has %s reject', async (_, run) => {
      const { duckdb } = await start();
      hold = /ducks/;
      const settled = vi.fn();
      const running = caught(run(duckdb)).finally(settled);
      await pass(49);
      expect(settled).not.toHaveBeenCalled();
      await pass(1);
      const error = await running;
      expect(error).toBeInstanceOf(DuckkitError);
      expect(error).toMatchObject(TIMED_OUT);
      // Nothing is wrong with DuckDB.
      expect(duckdb.status()).toBe('ready');

      hold = undefined;
      goOn();
      await expect(duckdb.query(sql`SELECT 1 AS a`)).resolves.toEqual([
        { a: 1 },
      ]);
    });

    it('does nothing to a query that is faster', async () => {
      const { duckdb } = await start();
      const query = sql`FROM ducks`;
      await expect(duckdb.query(query, { timeout: 50 })).resolves.toEqual([
        { id: 1 },
      ]);
      const file = await duckdb.toFile(query, 'a.csv', { timeout: 50 });
      expect(await textOf(file)).toBe('id\n1\n');
      await expect(
        duckdb.query(sql`SELECT nope`, { timeout: 50 }),
      ).rejects.toMatchObject({ code: 'query-failed' });
      // None is left behind.
      expect(vi.getTimerCount()).toBe(0);
    });

    it('does not count while DuckDB starts, nor while the query waits for its turn', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const { duckdb } = setup();
      hold = /CREATE/;
      const first = duckdb.query(sql`SELECT 'first' AS a`);
      const second = duckdb.query(sql`SELECT 'second' AS a`, { timeout: 50 });
      await pass(1000);
      hold = /first/;
      goOn();
      await pass(1000);
      goOn();
      await expect(first).resolves.toEqual([{ a: 'first' }]);
      await expect(second).resolves.toEqual([{ a: 'second' }]);
    });

    it('leaves a write to its end, and those behind it wait', async () => {
      const { duckdb } = await start();
      hold = /DELETE/;
      const write = caught(
        duckdb.exec(sql`DELETE FROM ducks`, {
          timeout: 50,
          changes: ['ducks'],
        }),
      );
      const next = duckdb.query(sql`FROM ducks`);
      const settled = vi.fn();
      void next.finally(settled);
      await pass(50);
      expect(await write).toMatchObject(TIMED_OUT);
      await pass(1000);
      expect(settled).not.toHaveBeenCalled();
      expect(duckdb.tableVersion('ducks')).toBe(0);

      goOn();
      await expect(next).resolves.toEqual([]);
      // Once it is true, and not when the caller gave up.
      expect(duckdb.tableVersion('ducks')).toBe(1);
    });

    it('is in the log as what DuckDB did, once that is done', async () => {
      const { duckdb } = await start();
      hold = /ducks/;
      const query = sql`FROM ducks`;
      const running = caught(duckdb.query(query, { timeout: 50 }));
      await pass(50);
      await running;
      expect(entries).toEqual([]);
      goOn();
      await settle();
      expect(entries).toEqual([
        expect.objectContaining({ query, rows: 1, error: undefined }),
      ]);
    });

    it('is the error in the log when DuckDB only got to prepare the query', async () => {
      const { duckdb, calls } = await start();
      hold = /ducks/;
      const query = sql`FROM ducks WHERE ${'a'} = 'a'`;
      const running = caught(duckdb.query(query, { timeout: 50 }));
      await pass(50);
      const error = await running;
      goOn();
      await settle();
      expect(entries).toEqual([
        expect.objectContaining({ query, rows: undefined, error }),
      ]);
      expect(calls.prepared).toEqual([]);
    });

    it('gives way to a signal that aborts first', async () => {
      const { duckdb } = await start();
      hold = /ducks/;
      const abort = new AbortController();
      const running = caught(
        duckdb.query(sql`FROM ducks`, { timeout: 50, signal: abort.signal }),
      );
      await pass(20);
      abort.abort('left');
      expect(await running).toBe('left');
      goOn();
    });

    it.each([0, -1, NaN])('cannot be %s', async (timeout) => {
      const { duckdb } = setup();
      await expect(duckdb.query(sql`SELECT 1`, { timeout })).rejects.toThrow(
        RangeError,
      );
      expect(duckdb.status()).toBe('idle');
    });

    it('puts sqlResource() and its helpers in the error state, and reload() tries again', async () => {
      const { duckdb } = await start();
      const options = { timeout: 50 };
      const query = sql`SELECT id FROM ducks`;
      const create = <T>(resource: () => T) =>
        TestBed.runInInjectionContext(resource);
      for (const [resource, value] of [
        [create(() => sqlResource(query, options)), [{ id: 1 }]],
        [create(() => sqlResource.first(query, options)), { id: 1 }],
        [create(() => sqlResource.scalar(query, options)), 1],
      ] as const) {
        hold = /ducks/;
        // The one after it has loaded already, or waits.
        resource.reload();
        TestBed.tick();
        await settle();
        await pass(50);
        TestBed.tick();
        expect(resource.status()).toBe('error');
        expect(resource.error()).toMatchObject(TIMED_OUT);
        hold = undefined;
        goOn();
        await settle();
        resource.reload();
        TestBed.tick();
        await vi.waitFor(() => expect(resource.value()).toEqual(value));
        resource.destroy();
      }
      expect(duckdb.status()).toBe('ready');
    });

    it('does not stop a query in the worker, which nothing can', async () => {
      const db = await startWorkerDuckDB();
      const { duckdb } = setup({ instantiate: async () => db });
      await duckdb.database();
      const write = caught(
        duckdb.exec(
          sql`DELETE FROM ducks WHERE id < (SELECT count(*) FROM range(60000000) t(i) WHERE sqrt(i) >= 0)`,
          { timeout: 50, changes: ['ducks'] },
        ),
      );
      let answered = false;
      const next = duckdb
        .query(sql`FROM ducks`)
        .finally(() => (answered = true));
      expect(await write).toMatchObject(TIMED_OUT);
      const connection = await duckdb.connection();
      // Not even this, as the worker does not hear it before the end.
      const cancelled = connection.cancelSent();
      expect(answered).toBe(false);
      expect(await cancelled).toBe(false);
      expect(await next).toEqual([]);
      expect(duckdb.tableVersion('ducks')).toBe(1);
      await db.terminate();
    });
  });

  describe('restart()', () => {
    it('rejects what runs and what waits, and the next query starts again', async () => {
      const { duckdb, instantiate, calls } = await start();
      await duckdb.exec(sql`INSERT INTO ducks VALUES (2)`);
      hold = /stuck/;
      const stuck = caught(duckdb.query(sql`SELECT 'stuck'`, { timeout: 50 }));
      const waiting = caught(duckdb.query(sql`SELECT 'waiting'`));
      await pass(50);
      expect(await stuck).toMatchObject(TIMED_OUT);

      duckdb.restart();
      const error = duckdb.error();
      expect(error).toMatchObject(RESTARTED);
      expect(duckdb.status()).toBe('error');
      // Once does.
      duckdb.restart();
      expect(duckdb.error()).toBe(error);
      const next = duckdb.query(sql`FROM ducks`);
      expect(duckdb.status()).toBe('loading');
      expect(await waiting).toBe(error);
      // What was there before `init` is what is there again.
      await expect(next).resolves.toEqual([{ id: 1 }]);
      expect(duckdb.error()).toBeUndefined();
      expect(instantiate).toHaveBeenCalledTimes(2);
      expect(calls.queries).not.toContain(`SELECT 'waiting'`);
      expect(entries.find(({ error }) => error)).toMatchObject({
        query: { text: `SELECT 'stuck'` },
        error,
      });
    });

    it('leaves a database of the app alone, but for the connection', async () => {
      const { duckdb, calls } = await start();
      duckdb.restart();
      await settle();
      expect(calls).toMatchObject({ closedConnections: 1, terminated: false });
    });

    it('ends the worker of one from instantiateDuckDB()', async () => {
      const first = nodeDuckDB(blocking);
      const worker = workerFailure(first.db);
      const instantiate = vi
        .fn<() => Promise<AsyncDuckDB>>()
        .mockResolvedValueOnce(first.db)
        .mockResolvedValue(nodeDuckDB(blocking).db);
      const { duckdb } = await start({ instantiate });
      duckdb.restart();
      expect(worker.signal.reason).toBe(duckdb.error());
      await expect(duckdb.query(sql`FROM ducks`)).resolves.toHaveLength(1);
    });

    it('ends a start that is stuck, and not the next one', async () => {
      const { duckdb, instantiate, calls } = setup();
      hold = /CREATE/;
      const first = caught(duckdb.query(sql`FROM ducks`));
      await vi.waitFor(() => expect(calls.connects).toBe(1));
      await new Promise((resolve) => setTimeout(resolve));
      expect(duckdb.status()).toBe('loading');

      duckdb.restart();
      expect(duckdb.error()).toMatchObject(RESTARTED);
      hold = undefined;
      const next = duckdb.query(sql`FROM ducks`);
      expect(await first).toMatchObject({
        code: 'start-failed',
        cause: RESTARTED,
      });
      expect(duckdb.status()).not.toBe('error');
      await expect(next).resolves.toEqual([{ id: 1 }]);
      expect(duckdb.status()).toBe('ready');
      expect(instantiate).toHaveBeenCalledTimes(2);
    });

    it('does nothing before the start, after one that failed, or without the app', async () => {
      const failing = vi.fn(init).mockImplementationOnce(() => {
        throw new Error('No data');
      });
      const { duckdb } = setup({ init: failing });
      duckdb.restart();
      expect(duckdb.status()).toBe('idle');
      const error = await caught(duckdb.query(sql`FROM ducks`));
      duckdb.restart();
      expect(duckdb.error()).toBe(error);
      await duckdb.query(sql`FROM ducks`);
      TestBed.resetTestingModule();
      duckdb.restart();
      expect(duckdb.status()).toBe('ready');
    });
  });

  it('runs only the first and the last of many quick changes', async () => {
    const { calls } = await start();
    const id = signal(0);
    const duck = TestBed.runInInjectionContext(() =>
      sqlResource.scalar<number>(({ sql }) => sql`SELECT ${id()} AS duck`),
    );
    hold = /duck/;
    TestBed.tick();
    await settle();
    calls.queries.length = 0;
    calls.prepared.length = 0;
    for (let i = 1; i <= 20; i++) {
      id.set(i);
      TestBed.tick();
      await settle();
    }
    hold = undefined;
    goOn();
    await TestBed.inject(ApplicationRef).whenStable();
    expect(duck.value()).toBe(20);
    // DuckDB had the first one already, and only prepared it.
    expect(calls.prepared.map(({ text }) => text)).toEqual([
      'SELECT 20 AS duck',
    ]);
  });

  describe('a transaction on the shared connection', () => {
    const count = async (duckdb: DuckDB) =>
      (await duckdb.query(sql`FROM ducks`)).length;

    it('has queries of others in it when BEGIN and COMMIT are two calls', async () => {
      const { duckdb } = setup();
      const begin = duckdb.exec(sql`BEGIN; INSERT INTO ducks VALUES (2)`);
      const other = duckdb.exec(sql`INSERT INTO ducks VALUES (3)`);
      const end = duckdb.exec(sql`ROLLBACK`);
      await Promise.all([begin, other, end]);
      // That of the other is gone as well, though it was told that it worked.
      expect(await count(duckdb)).toBe(1);
    });

    it('has none in it when it is one call', async () => {
      const { duckdb } = setup();
      await Promise.all([
        duckdb.exec(sql`BEGIN; INSERT INTO ducks VALUES (2); ROLLBACK`),
        duckdb.exec(sql`INSERT INTO ducks VALUES (3)`),
        duckdb.exec(sql`BEGIN; INSERT INTO ducks VALUES (4); COMMIT`),
      ]);
      expect(await count(duckdb)).toBe(3);
    });
  });
});
