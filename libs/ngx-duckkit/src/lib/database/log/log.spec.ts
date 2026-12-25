import {
  ApplicationRef,
  EnvironmentInjector,
  ErrorHandler,
  Injector,
  NgZone,
  computed,
  createEnvironmentInjector,
  effect,
  signal,
} from '@angular/core';
import { TestBed } from '@angular/core/testing';
import type { AsyncDuckDB } from '@duckdb/duckdb-wasm';
import {
  KeptDuckDB,
  keepDuckDB,
  nodeDuckDB,
  startBlockingDuckDB,
  workerFailure,
} from '../../../testing/node-duckdb';
import { DuckkitError } from '../../core/errors/errors';
import { sqlLiteral } from '../../core/sql/literals';
import { sql } from '../../core/sql/sql';
import { SqlQuery } from '../../core/sql/types';
import { sqlResource } from '../../resource/sql-resource/sql-resource';
import { tableResource } from '../../resource/table-resource/table-resource';
import { DuckDB, provideDuckDB } from '../duckdb/duckdb';
import { DuckDBOptions } from '../duckdb/types';
import { SqlQueryError } from '../errors/errors';
import { selfHostedBundles } from '../instantiate/instantiate';
import { logQueries } from './log';
import { QueryLogEntry } from './types';

// The tests share a real DuckDB, which takes seconds to start on a busy machine.
vi.setConfig({ testTimeout: 30_000 });

const caught = (promise: Promise<unknown>) =>
  promise.then(
    () => expect.unreachable('It did not reject.'),
    (error: unknown) => error,
  );

describe('the log of provideDuckDB()', () => {
  let blocking: Awaited<ReturnType<typeof startBlockingDuckDB>>;
  let node: ReturnType<typeof nodeDuckDB>;
  let entries: QueryLogEntry[];
  /** Which statements DuckDB answers only once the test calls `goOn`. */
  let hold: RegExp | undefined;
  let goOn: () => void;

  beforeAll(async () => {
    blocking = await startBlockingDuckDB();
  });

  beforeEach(() => {
    entries = [];
    hold = undefined;
    node = nodeDuckDB(blocking);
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
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const log = (entry: QueryLogEntry) => void entries.push(entry);

  /** An injector of its own, which a test can destroy. */
  function setup(options: DuckDBOptions = {}, providers: unknown[] = []) {
    const injector = createEnvironmentInjector(
      [
        provideDuckDB({ instantiate: async () => node.db, log, ...options }),
        ...(providers as []),
      ],
      TestBed.inject(EnvironmentInjector),
    );
    return { injector, duckdb: injector.get(DuckDB) };
  }

  const isHeld = () => vi.waitUntil(() => goOn !== undefined);
  beforeEach(() => (goOn = undefined as unknown as () => void));

  it('has the query, its name, its rows and its times', async () => {
    const { duckdb } = setup();
    const query = sql`SELECT unnest([1, 2, 3]) AS a, ${'x'} AS b`;
    await duckdb.query(query, { debugName: 'numbers' });

    expect(entries).toEqual([
      {
        query,
        debugName: 'numbers',
        rows: 3,
        waited: expect.any(Number),
        took: expect.any(Number),
        error: undefined,
      },
    ]);
    expect(entries[0].query).toBe(query);
    expect(entries[0].waited).toBeGreaterThan(0);
    expect(entries[0].took).toBeGreaterThan(0);
  });

  it('counts the start of DuckDB and the queries before it as waiting', async () => {
    const { duckdb } = setup({
      instantiate: async () => {
        await new Promise((resolve) => setTimeout(resolve, 60));
        return node.db;
      },
    });
    hold = /slow/;
    const slow = duckdb.query(sql`SELECT 'slow' AS a`);
    const next = duckdb.query(sql`SELECT 'next' AS a`);
    await isHeld();
    await new Promise((resolve) => setTimeout(resolve, 60));
    goOn();
    await Promise.all([slow, next]);

    const [first, second] = entries;
    // Timers may fire a little early.
    expect(first.waited).toBeGreaterThan(50);
    expect(first.took).toBeGreaterThan(50);
    expect(second.query.text).toContain('next');
    expect(second.waited).toBeGreaterThanOrEqual(first.waited + first.took - 5);
  });

  it('has the error that the caller gets, and no rows', async () => {
    const { duckdb } = setup();
    const wrong = await caught(duckdb.query(sql`SELECT nothing`));
    const bound = await caught(
      duckdb.exec(sql`DELETE FROM nowhere WHERE a = ${'x'}`),
    );
    const file = await caught(duckdb.toFile(sql`SELECT nothing`, 'a.csv'));

    expect(wrong).toBeInstanceOf(SqlQueryError);
    expect(entries.map(({ error }) => error)).toEqual([wrong, bound, file]);
    expect(entries[0].error).toBe(wrong);
    expect(entries[1].error).toBe(bound);
    expect(entries[2].error).toBe(file);
    expect(entries.map(({ rows }) => rows)).toEqual([
      undefined,
      undefined,
      undefined,
    ]);
  });

  it('has the rows of queryArrow(), and its name', async () => {
    const { duckdb } = setup();
    const query = sql`FROM range(${3})`;
    await duckdb.queryArrow(query, { debugName: 'chart' });
    expect(entries).toMatchObject([{ query, debugName: 'chart', rows: 3 }]);
  });

  it('has exec() and toFile() without rows, and with the query of the app', async () => {
    const { duckdb } = setup();
    const write = sql`CREATE OR REPLACE TEMP TABLE logged AS SELECT ${1} AS a`;
    const read = sql`FROM logged WHERE a = ${1}`;
    await duckdb.exec(write, { debugName: 'write' });
    await duckdb.toFile(read, 'logged.csv');

    expect(entries.map(({ query }) => query)).toEqual([write, read]);
    expect(entries.map(({ rows }) => rows)).toEqual([undefined, undefined]);
    expect(entries.map(({ debugName }) => debugName)).toEqual([
      'write',
      undefined,
    ]);
  });

  it('has the resources by their debugName, and not how a table is dropped', async () => {
    const { injector } = setup();
    const query = sql`SELECT unnest([1, 2]) AS a`;
    const source = signal<SqlQuery | undefined>(query);
    const table = tableResource(source, { injector, debugName: 'table' });
    const rows = sqlResource(({ sql, chain }) => sql`FROM ${chain(table)}`, {
      injector,
      debugName: 'rows',
    });
    sqlResource(sql`SELECT 1 AS a`, { injector });
    await TestBed.inject(ApplicationRef).whenStable();
    expect(rows.value()).toEqual([{ a: 1 }, { a: 2 }]);
    source.set(undefined);
    TestBed.tick();
    await vi.waitUntil(() =>
      node.calls.queries.some((text) => text.startsWith('DROP')),
    );

    const seen = entries.map(({ debugName, rows }) => [debugName, rows]);
    expect(seen).toHaveLength(3);
    expect(seen).toEqual(
      expect.arrayContaining([
        ['table', undefined],
        ['rows', 2],
        [undefined, 1],
      ]),
    );
    expect(entries.find(({ debugName }) => debugName === 'table')?.query).toBe(
      query,
    );
  });

  it('has the error of a tableResource()', async () => {
    const { injector } = setup();
    const table = tableResource(() => sql`SELECT nothing`, { injector });
    await TestBed.inject(ApplicationRef).whenStable();
    expect(table.error()).toBeInstanceOf(SqlQueryError);
    expect(entries.map(({ error }) => error)).toEqual([table.error()]);
  });

  it('has a query that nobody waits for any more, once it has ended', async () => {
    const { duckdb } = setup();
    await duckdb.database();
    hold = /slow/;
    const abort = new AbortController();
    const slow = duckdb.query(sql`SELECT 'slow' AS a`, {
      signal: abort.signal,
    });
    await isHeld();
    abort.abort();
    await caught(slow);
    expect(entries).toEqual([]);
    goOn();
    await vi.waitUntil(() => entries.length > 0);
    expect(entries).toMatchObject([{ rows: 1, error: undefined }]);
  });

  it('does not have a query that DuckDB never ran', async () => {
    const { duckdb } = setup();
    await duckdb.database();
    hold = /slow/;
    const slow = duckdb.query(sql`SELECT 'slow' AS a`);
    await isHeld();
    const abort = new AbortController();
    const waiting = caught(
      duckdb.query(sql`SELECT 'waiting' AS a`, { signal: abort.signal }),
    );
    abort.abort();
    await waiting;
    goOn();
    await slow;
    // DuckDB cannot be sent this one.
    await caught(duckdb.query(sql`SELECT '${'x'}'`));

    // Aborted while DuckDB prepared it.
    goOn = undefined as unknown as () => void;
    hold = /prepared/;
    const prepared = new AbortController();
    const cancelled = caught(
      duckdb.query(sql`SELECT 'prepared', ${'x'}`, { signal: prepared.signal }),
    );
    await isHeld();
    prepared.abort();
    await cancelled;
    goOn();
    await duckdb.query(sql`SELECT 'last' AS a`);

    expect(node.calls.prepared).toEqual([]);
    expect(entries.map(({ query }) => query.text)).toEqual([
      `SELECT 'slow' AS a`,
      `SELECT 'last' AS a`,
    ]);
  });

  it('does not have the start, nor what the library or the app asks a connection', async () => {
    const { duckdb } = setup({
      tables: {
        ducks: async () => ({
          data: new TextEncoder().encode('id\n1'),
          format: 'csv',
        }),
      },
      init: ({ connection }) => connection.query('SELECT 1'),
    });
    await duckdb.refresh('ducks');
    const connection = await duckdb.connection();
    await connection.query('SELECT 2');
    expect(node.calls.queries.length).toBeGreaterThan(3);
    expect(entries).toEqual([]);
  });

  it('has only the query after which DuckDB was asked whether it works', async () => {
    const { duckdb } = setup();
    const connection = await duckdb.connection();
    const { query } = connection;
    connection.query = async () => {
      connection.query = query;
      throw new Error('table index is out of bounds');
    };
    node.calls.queries.length = 0;
    const error = await caught(duckdb.query(sql`SELECT 1`));
    // It did ask.
    expect(node.calls.queries).toHaveLength(1);
    expect(entries.map((entry) => entry.error)).toEqual([error]);
  });

  it.each(['query', 'toFile', 'tableResource'] as const)(
    'has a %s() that ran when the worker failed, though DuckDB never answers',
    async (method) => {
      const failure = workerFailure(node.db);
      const { duckdb, injector } = setup();
      await duckdb.database();
      hold = /slow/;
      const query = sql`SELECT 'slow' AS a`;
      if (method === 'query') void caught(duckdb.query(query));
      if (method === 'toFile') void caught(duckdb.toFile(query, 'a.csv'));
      if (method === 'tableResource') {
        tableResource(() => query, { injector });
        TestBed.tick();
      }
      const waiting = caught(duckdb.query(sql`SELECT 'waiting' AS a`));
      await isHeld();
      const reason = new DuckkitError('worker-failed', 'It crashed.');
      failure.abort(reason);
      await waiting;
      await vi.waitUntil(() => entries.length > 0);
      expect(entries).toEqual([
        expect.objectContaining({ query, rows: undefined }),
      ]);
      expect(entries[0].error).toBe(reason);
      injector.destroy();
    },
  );

  it('has a query that goes on in a database of the app after the injector is destroyed', async () => {
    hold = /slow/;
    const { duckdb, injector } = setup();
    const slow = caught(duckdb.query(sql`SELECT 'slow' AS a`));
    await isHeld();
    injector.destroy();
    await slow;
    expect(entries).toEqual([]);
    goOn();
    await vi.waitUntil(() => entries.length > 0);
    expect(entries).toHaveLength(1);
  });

  it('has a query that ended with the worker, as the injector was destroyed', async () => {
    const kept = keepDuckDB();
    let isStuck = false;
    vi.stubGlobal(
      'Worker',
      class extends kept.Worker {
        override postMessage(
          ...args: Parameters<InstanceType<KeptDuckDB['Worker']>['postMessage']>
        ): void {
          if (JSON.stringify(args[0].data)?.includes('stuck')) isStuck = true;
          else super.postMessage(...args);
        }
      },
    );
    const { duckdb, injector } = setup({
      instantiate: undefined,
      bundles: selfHostedBundles(),
    });
    const stuck = caught(duckdb.query(sql`SELECT 'stuck' AS a`));
    await vi.waitUntil(() => isStuck, 20_000);
    injector.destroy();
    const error = await stuck;
    expect(error).toMatchObject({ code: 'destroyed' });
    await vi.waitUntil(() => entries.length > 0);
    expect(entries.map((entry) => entry.error)).toEqual([error]);
    await kept.end();
  });

  it('gives what it throws to the ErrorHandler, and leaves the query alone', async () => {
    const thrown = new Error('log');
    const handleError = vi.fn();
    const { duckdb } = setup(
      {
        log: (entry) => {
          log(entry);
          throw thrown;
        },
      },
      [{ provide: ErrorHandler, useValue: { handleError } }],
    );
    await expect(duckdb.query(sql`SELECT 1 AS a`)).resolves.toEqual([{ a: 1 }]);
    expect(await caught(duckdb.query(sql`SELECT nothing`))).toBeInstanceOf(
      SqlQueryError,
    );
    expect(entries).toHaveLength(2);
    expect(handleError.mock.calls).toEqual([[thrown], [thrown]]);
  });

  it('runs outside the zone, its ErrorHandler inside, and follows no signal', async () => {
    const { AsyncLocalStorage } =
      globalThis.process.getBuiltinModule('async_hooks');
    const zone = new AsyncLocalStorage<boolean>();
    const inside = () => zone.getStore() ?? true;
    const ran: Record<string, boolean> = {};
    const count = signal(0);
    const { duckdb, injector } = setup(
      {
        log: (entry) => {
          log(entry);
          ran['log'] = inside();
          count();
          count.update((n) => n + 1);
          throw new Error('log');
        },
      },
      [
        {
          provide: NgZone,
          useValue: {
            run: <T>(fn: () => T): T => zone.run(true, fn),
            runOutsideAngular: <T>(fn: () => T): T => zone.run(false, fn),
          },
        },
        {
          provide: ErrorHandler,
          useValue: { handleError: () => (ran['handler'] = inside()) },
        },
      ],
    );
    // A query in a computed() must neither write signals nor depend on those of the log.
    const asked = computed(() => duckdb.query(sql`SELECT 1 AS a`));
    let runs = 0;
    effect(() => void (asked(), runs++), {
      injector: TestBed.inject(Injector),
    });
    TestBed.tick();
    await asked();
    TestBed.tick();
    expect(ran).toEqual({ log: false, handler: true });
    expect([count(), runs, entries.length]).toEqual([1, 1, 1]);
    injector.destroy();
  });

  it('measures nothing without a log', async () => {
    const now = vi.spyOn(performance, 'now');
    const { duckdb } = setup({ log: undefined });
    await duckdb.query(sql`SELECT ${1} AS a`, { debugName: 'a' });
    await duckdb.toFile(sql`SELECT 1 AS a`, 'a.csv');
    const own = now.mock.calls.length;
    now.mockClear();
    const logged = setup().duckdb;
    await logged.query(sql`SELECT ${1} AS a`);
    await logged.toFile(sql`SELECT 1 AS a`, 'a.csv');
    // Others may use it too, so this compares the two.
    expect(now.mock.calls.length).toBe(own + 6);
  });
});

describe('the log when a query runs again', () => {
  it('has both runs, as DuckDB may have done the first', async () => {
    const blocking = await startBlockingDuckDB();
    const first = nodeDuckDB(blocking).db;
    const failure = workerFailure(first);
    const connect = first.connect.bind(first);
    let isStuck = false;
    first.connect = async () => {
      const connection = await connect();
      const { query } = connection;
      connection.query = ((text: string) => {
        if (!text.includes('again')) return query(text);
        isStuck = true;
        return new Promise(() => undefined);
      }) as typeof query;
      return connection;
    };
    const databases: AsyncDuckDB[] = [first, nodeDuckDB(blocking).db];
    const entries: QueryLogEntry[] = [];
    TestBed.configureTestingModule({
      providers: [
        provideDuckDB({
          instantiate: async () => databases.shift() as AsyncDuckDB,
          log: (entry) => void entries.push(entry),
        }),
      ],
    });
    const rows = TestBed.inject(DuckDB).query(sql`SELECT 'again' AS a`);
    await vi.waitUntil(() => isStuck);
    const closed = new DuckkitError('tab-closed', 'It closed.');
    failure.abort(closed);
    await expect(rows).resolves.toEqual([{ a: 'again' }]);
    expect(entries.map(({ rows, error }) => [rows, error])).toEqual([
      [undefined, closed],
      [1, undefined],
    ]);
    expect(entries[1].waited).toBeGreaterThan(entries[0].waited);
  });
});

describe('logQueries', () => {
  const entry: QueryLogEntry = {
    query: sql`SELECT *
      FROM orders WHERE region = ${'EMEA'}`,
    debugName: 'orders',
    rows: 12,
    waited: 120.04,
    took: 3.4159,
    error: undefined,
  };
  let shown: ReturnType<typeof vi.spyOn>;
  let warned: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    shown = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    warned = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('shows a line, and the values', () => {
    logQueries(entry);
    expect(shown.mock.calls).toEqual([
      [
        '[ngx-duckkit] %s',
        'orders: 12 rows, 3.4 ms (waited 120.0 ms) SELECT * FROM orders WHERE region = ?',
        ['EMEA'],
      ],
    ]);
  });

  it('leaves out what there is not, and cuts a long text', () => {
    const query = sql`SELECT ${sqlLiteral('x'.repeat(400))}`;
    logQueries({ ...entry, query, debugName: undefined, rows: 1 });
    const [, line, ...values] = shown.mock.calls[0] as string[];
    expect(line).toMatch(/^1 row, 3\.4 ms \(waited 120\.0 ms\) SELECT 'x+…$/);
    expect(line.length).toBeLessThan(350);
    expect(values).toEqual([]);
  });

  it('warns of an error, with its message', () => {
    logQueries({ ...entry, rows: undefined, error: new Error('No table.') });
    expect(shown).not.toHaveBeenCalled();
    expect(warned.mock.calls[0][1]).toBe(
      'orders: failed, 3.4 ms (waited 120.0 ms) SELECT * FROM orders WHERE region = ? \nNo table.',
    );
  });

  it('does nothing in production mode', () => {
    vi.stubGlobal('ngDevMode', false);
    logQueries(entry);
    logQueries({ ...entry, error: new Error('No table.') });
    expect(shown).not.toHaveBeenCalled();
    expect(warned).not.toHaveBeenCalled();
  });
});
