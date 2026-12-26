import {
  EnvironmentInjector,
  InjectionToken,
  computed,
  createEnvironmentInjector,
  inject,
  signal,
} from '@angular/core';
import { TestBed } from '@angular/core/testing';
import type { AsyncDuckDB } from '@duckdb/duckdb-wasm';
import {
  duckdbDistFiles,
  nodeDuckDB,
  startBlockingDuckDB,
} from '../../../testing/node-duckdb';
import { DuckkitError } from '../../core/errors/errors';
import { SqlResultError } from '../../core/rows/errors';
import { sql, toSqlQuery } from '../../core/sql/sql';
import { SqlParam } from '../../core/sql/types';
import { DuckDBStartError, SqlQueryError } from '../errors/errors';
import { WORKER_FAILURES } from '../instantiate/constants';
import { DuckDBInitContext } from '../instantiate/types';
import { DuckDB, provideDuckDB } from './duckdb';
import { DuckDBOptions } from './types';

// Some of the tests run queries that take seconds on a busy machine.
vi.setConfig({ testTimeout: 30_000 });

type Blocking = Awaited<ReturnType<typeof startBlockingDuckDB>>;

describe('DuckDB', () => {
  let blocking: Blocking;

  beforeAll(async () => {
    blocking = await startBlockingDuckDB();
  });

  function setup(options: DuckDBOptions = {}) {
    const engine = nodeDuckDB(blocking);
    const instantiate = vi.fn(async () => engine.db);
    TestBed.configureTestingModule({
      providers: [provideDuckDB({ instantiate, ...options })],
    });
    return { duckdb: TestBed.inject(DuckDB), instantiate, calls: engine.calls };
  }

  it('runs a query and returns plain rows', async () => {
    const { duckdb } = setup();

    await expect(
      duckdb.query(sql`SELECT 42 AS answer, 'duck' AS name`),
    ).resolves.toEqual([{ answer: 42, name: 'duck' }]);
  });

  it('starts lazily, once, even for concurrent queries', async () => {
    const { duckdb, instantiate } = setup();
    expect(duckdb.status()).toBe('idle');
    expect(instantiate).not.toHaveBeenCalled();

    const pending = Promise.all([
      duckdb.query(sql`SELECT 1 AS a`),
      duckdb.query(sql`SELECT 2 AS a`),
    ]);
    expect(duckdb.status()).toBe('loading');

    await expect(pending).resolves.toEqual([[{ a: 1 }], [{ a: 2 }]]);
    expect(instantiate).toHaveBeenCalledTimes(1);
    expect(duckdb.status()).toBe('ready');
  });

  it('can start from a computed(), and does not make it depend on starting', async () => {
    const source = signal(1);
    const engine = nodeDuckDB(blocking);
    const { duckdb } = setup({
      instantiate: async () => (source(), engine.db),
    });
    // As a template reads it, with the async pipe.
    const rows = computed(() => duckdb.query(sql`SELECT 1 AS a`));
    const first = rows();
    await expect(first).resolves.toEqual([{ a: 1 }]);

    source.set(2);
    expect(rows()).toBe(first);
  });

  it('gives each of many queries its own answer, also when others fail or are aborted', async () => {
    const { duckdb, calls } = setup();
    const wrong: unknown[] = [];
    const queries = Array.from({ length: 300 }, async (_, i) => {
      const abort = new AbortController();
      const { signal } = abort;
      const fails = i % 7 === 0;
      const answer = fails
        ? duckdb.query(sql`SELECT ${i} AS i FROM missing`, { signal })
        : duckdb.query(sql`SELECT ${i} AS i`, { signal });
      // Some before their turn, some while they run, and some when they are done.
      const aborts = i % 3 === 0;
      if (aborts) setTimeout(() => abort.abort('stopped'), i % 40);

      const result = await answer.catch((error: unknown) => error);
      const right =
        (aborts && result === 'stopped') ||
        (fails
          ? result instanceof SqlQueryError && result.query.params[0] === i
          : Array.isArray(result) && result[0].i === i);
      if (!right) wrong.push([i, result]);
    });
    await Promise.all(queries);

    expect(wrong).toEqual([]);
    // Nothing is left behind that holds up the next query.
    await expect(duckdb.query(sql`SELECT ${1} AS i`)).resolves.toEqual([
      { i: 1 },
    ]);
    expect(calls.closedStatements).toBe(calls.prepared.length);
  });

  it('runs init once, before the first query, in an injection context', async () => {
    const TABLE = new InjectionToken<string>('TABLE', {
      factory: () => 'ducks_init',
    });
    const init = vi.fn(async ({ connection }: DuckDBInitContext) => {
      const table = inject(TABLE);
      await connection.query(
        `CREATE OR REPLACE TABLE ${table} AS SELECT * FROM (VALUES ('Mallard'), ('Teal')) t(name)`,
      );
    });
    const { duckdb } = setup({ init });

    await expect(
      duckdb.query(sql`SELECT count(*) AS n FROM ducks_init`),
    ).resolves.toEqual([{ n: 2 }]);
    await duckdb.query(sql`SELECT 1`);
    expect(init).toHaveBeenCalledTimes(1);
  });

  it('writes numbers into the text, binds other values, and closes the statement', async () => {
    const { duckdb, calls } = setup();

    const rows = await duckdb.query(
      sql`SELECT x, ${'a'} AS a FROM range(10) t(x) WHERE x IN ${[2, 4, 6]} AND x > ${3} ORDER BY x`,
    );

    expect(rows).toEqual([
      { x: 4, a: 'a' },
      { x: 6, a: 'a' },
    ]);
    expect(calls.prepared).toEqual([
      {
        text: 'SELECT x, $1 AS a FROM range(10) t(x) WHERE x IN (2, 4, 6) AND x > 3 ORDER BY x',
        params: ['a'],
      },
    ]);
    expect(calls.closedStatements).toBe(1);
  });

  it('passes backslashes in the SQL text to DuckDB as written, as regular expressions need', async () => {
    const { duckdb } = setup();

    await expect(
      duckdb.query(
        sql`SELECT regexp_matches(${'order-42'}, '\d+$') AS digits, regexp_replace(${'a b'}, '\s', '_') AS joined`,
      ),
    ).resolves.toEqual([{ digits: true, joined: 'a_b' }]);
  });

  it('matches no row with IN an empty list, and every row with NOT IN it', async () => {
    const { duckdb } = setup();
    const none: number[] = [];

    await expect(
      duckdb.query(
        sql`SELECT count(*) AS n FROM range(5) t(x) WHERE x IN ${none}`,
      ),
    ).resolves.toEqual([{ n: 0 }]);
    await expect(
      duckdb.query(
        sql`SELECT count(*) AS n FROM (VALUES (1), (NULL)) t(x) WHERE x NOT IN ${none}`,
      ),
    ).resolves.toEqual([{ n: 2 }]);
  });

  it('sends Date, bigint and undefined in a form DuckDB-WASM accepts', async () => {
    const { duckdb, calls } = setup();
    const huge = 2n ** 62n;

    const [row] = await duckdb.query(
      sql`SELECT ${new Date(Date.UTC(2026, 11, 14))}::DATE AS d, ${5n} + 1 AS small, ${huge}::HUGEINT::VARCHAR AS huge, ${undefined} AS nothing`,
    );

    expect(calls.prepared).toEqual([
      {
        text: `SELECT $1 ::DATE AS d, 5 + 1 AS small, ${huge} ::HUGEINT::VARCHAR AS huge, NULL AS nothing`,
        params: ['2026-12-14T00:00:00.000Z'],
      },
    ]);
    expect(row).toEqual({
      d: Date.UTC(2026, 11, 14),
      small: 6,
      huge: huge.toString(),
      nothing: null,
    });
  });

  it('sends an infinite number as itself, not as NULL, and NaN as NULL', async () => {
    const { duckdb } = setup();
    const matches = async (max: number, type: string) => {
      const [row] = await duckdb.query(
        sql`SELECT count(*) AS n FROM range(3) t(i) WHERE i::DOUBLE <= ${max}`,
      );
      return `${type}: ${row['n']}`;
    };

    expect(await matches(Infinity, 'all')).toBe('all: 3');
    expect(await matches(-Infinity, 'none')).toBe('none: 0');
    // As JSON does, and as an empty number field means.
    expect(await duckdb.query(sql`SELECT ${NaN} IS NULL AS missing`)).toEqual([
      { missing: true },
    ]);
    // Other types have no infinity: an error, where NULL would match no row and hide it.
    await expect(
      duckdb.query(sql`SELECT 1 WHERE 1.5 <= ${Infinity}`),
    ).rejects.toMatchObject({
      kind: 'Conversion',
      message: expect.stringMatching(/Infinity/),
    });
  });

  it('gives back text, small and large numbers exactly as they were bound', async () => {
    const { duckdb } = setup();
    for (const value of [
      '',
      "it's",
      '🦆 żółw',
      'a\u0000b',
      '$1 ?',
      5e-324,
      1e300,
      0.1,
      -1.5e-7,
      true,
    ])
      expect(await duckdb.query(sql`SELECT ${value} AS v`)).toEqual([
        { v: value },
      ]);
  });

  it('sends a Date as its instant in UTC, which matches values read from rows and TIMESTAMPTZ', async () => {
    const { duckdb } = setup();
    const [read] = await duckdb.query<{ day: number; ts: number }>(
      sql`SELECT DATE '2024-01-15' AS day, TIMESTAMP '2024-01-15 10:00:00' AS ts`,
    );

    await expect(
      duckdb.query(
        sql`SELECT ${new Date(read.day)} = DATE '2024-01-15' AS day,
                   ${new Date(read.ts)} = TIMESTAMP '2024-01-15 10:00:00' AS ts,
                   ${new Date('2024-01-15T10:00:00+01:00')} = TIMESTAMPTZ '2024-01-15 09:00:00+00' AS tstz`,
      ),
    ).resolves.toEqual([{ day: true, ts: true, tstz: true }]);
  });

  it('matches a date picked east of UTC to the day before, unless the day is sent as text', async () => {
    const { duckdb } = setup();
    // Midnight on 15 January in Warsaw (UTC+1), as a date picker there gives it.
    const picked = new Date('2024-01-15T00:00:00+01:00');
    const ordersOn = (day: SqlParam) =>
      duckdb.query(
        sql`SELECT day::VARCHAR AS day FROM (VALUES (DATE '2024-01-14'), (DATE '2024-01-15')) t(day) WHERE day = ${day}`,
      );

    await expect(ordersOn(picked)).resolves.toEqual([{ day: '2024-01-14' }]);
    await expect(ordersOn('2024-01-15')).resolves.toEqual([
      { day: '2024-01-15' },
    ]);
  });

  it('returns 64-bit integers as bigint when configured', async () => {
    const { duckdb } = setup({ bigint: 'bigint' });

    await expect(
      duckdb.query(sql`SELECT count(*) AS n FROM range(3)`),
    ).resolves.toEqual([{ n: 3n }]);
  });

  it('rejects with the DuckDB error for invalid SQL, naming the query and the place', async () => {
    const { duckdb } = setup();

    const error = await duckdb.query(sql`SELEC ${1}`).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(SqlQueryError);
    expect(error).toMatchObject({
      code: 'query-failed',
      message:
        'Parser Error: syntax error at or near "SELEC"\n\nLINE 1: SELEC ?\n        ^',
      kind: 'Parser',
      subtype: 'SYNTAX_ERROR',
      position: 0,
      query: { text: 'SELEC ?', params: [1] },
      cause: expect.any(Error),
    });
    await expect(duckdb.query(sql`SELECT 1 AS ok`)).resolves.toEqual([
      { ok: 1 },
    ]);
  });

  it('reports what DuckDB did not find, what it suggests, and where, as a string index', async () => {
    const { duckdb } = setup();
    // Before the error: a second line, and letters of two and four bytes in UTF-8.
    const text = `SELECT 'zażółć 🦆' AS label,\n  nam FROM (SELECT 1 AS name, 2 AS nama) t`;

    const error = await duckdb.query(toSqlQuery(text)).catch((e: unknown) => e);
    expect(error).toMatchObject({
      kind: 'Binder',
      subtype: 'COLUMN_NOT_FOUND',
      identifier: 'nam',
      candidates: ['nama', 'name'],
      position: text.indexOf('nam FROM'),
    });
    expect((error as SqlQueryError).message).toBe(
      'Binder Error: Referenced column "nam" not found in FROM clause!\nCandidate bindings: "nama", "name"' +
        '\n\nLINE 2:   nam FROM (SELECT 1 AS name, 2 AS nama) t\n          ^',
    );
  });

  it.each([
    '\ufeffSELECT nam',
    'SELECT\u00a01,\u2003nam',
    `SELECT '\u00a0' AS "\u00a0", $$\u00a0$$, nam -- \u00a0`,
    'SELECT -- \u00a0\n\u00a0nam',
  ])('finds the place after spaces that are not plain: %j', async (text) => {
    const { duckdb } = setup();
    const error = duckdb.query(toSqlQuery(text));
    if (duckdbDistFiles().includes('duckdb-base.wasm')) {
      // DuckDB 2 counts them as they were, so the place is a few characters too far.
      await expect(error).rejects.toMatchObject({ kind: 'Binder' });
      return;
    }
    await expect(error).rejects.toMatchObject({
      position: text.indexOf('nam'),
    });
  });

  it('leaves out the place when DuckDB gives none', async () => {
    const { duckdb } = setup();

    const error = await duckdb
      .query(
        sql`CREATE TEMP TABLE pk (a INT PRIMARY KEY); INSERT INTO pk VALUES (1), (1)`,
      )
      .catch((e: unknown) => e);
    expect(error).toMatchObject({
      kind: 'Constraint',
      position: undefined,
      candidates: [],
      message:
        'Constraint Error: PRIMARY KEY or UNIQUE constraint violation: duplicate key "1"',
    });
  });

  it('reads the kind from a text error, as DuckDB gives with errors_as_json off', async () => {
    const { duckdb } = setup();
    await (await duckdb.connection()).query('SET errors_as_json = false');

    const error = await duckdb.query(sql`SELECT nope`).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(SqlQueryError);
    expect(error).toMatchObject({
      kind: 'Binder',
      position: undefined,
      message: expect.stringMatching(
        /^Binder Error: Referenced column "nope".*\n\nLINE 1: SELECT nope\n/s,
      ),
    });
  });

  it('rejects a result with two columns of the same name, naming the query', async () => {
    const { duckdb } = setup();

    const error = await duckdb
      .query(sql`SELECT ${1} AS id, 2 AS id`)
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(SqlResultError);
    expect(error).toMatchObject({
      code: 'duplicate-columns',
      columns: ['id'],
      message: expect.stringMatching(/"id"/),
      query: { text: 'SELECT ? AS id, 2 AS id', params: [1] },
    });
  });

  it('reports a failed start, and tries again on the next query', async () => {
    const engine = nodeDuckDB(blocking);
    const unreachable = new Error('CDN unreachable');
    const instantiate = vi
      .fn<() => Promise<AsyncDuckDB>>()
      .mockRejectedValueOnce(unreachable)
      .mockResolvedValue(engine.db);
    TestBed.configureTestingModule({
      providers: [provideDuckDB({ instantiate })],
    });
    const duckdb = TestBed.inject(DuckDB);

    const error = await duckdb.query(sql`SELECT 1`).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(DuckDBStartError);
    expect(error).toMatchObject({
      code: 'start-failed',
      message: 'CDN unreachable',
      cause: unreachable,
    });
    expect(duckdb.status()).toBe('error');
    expect(duckdb.error()).toBe(error);

    await expect(duckdb.query(sql`SELECT 1 AS a`)).resolves.toEqual([{ a: 1 }]);
    expect(duckdb.status()).toBe('ready');
    expect(duckdb.error()).toBeUndefined();
    expect(instantiate).toHaveBeenCalledTimes(2);
  });

  it('tries again after a start that failed before its first await', async () => {
    const engine = nodeDuckDB(blocking);
    let attempts = 0;
    TestBed.configureTestingModule({
      providers: [
        provideDuckDB({
          // Not async: the first call throws at once instead of returning a rejected promise.
          instantiate: () => {
            if (++attempts === 1) throw new Error('No Worker yet');
            return Promise.resolve(engine.db);
          },
        }),
      ],
    });
    const duckdb = TestBed.inject(DuckDB);

    await expect(duckdb.query(sql`SELECT 1`)).rejects.toThrow('No Worker yet');
    await expect(duckdb.query(sql`SELECT 1 AS a`)).resolves.toEqual([{ a: 1 }]);
    expect(attempts).toBe(2);
  });

  it('fails queries with the init error, and closes the connection it opened', async () => {
    const { duckdb, calls } = setup({
      init: () => {
        throw new Error('seed failed');
      },
    });

    await expect(duckdb.query(sql`SELECT 1`)).rejects.toMatchObject({
      code: 'start-failed',
      message: 'seed failed',
    });
    expect(duckdb.status()).toBe('error');
    await vi.waitFor(() => expect(calls.closedConnections).toBe(1));
    expect(calls.terminated).toBe(false);
  });

  it('passes on a start error that has its own code', async () => {
    vi.stubGlobal('Worker', undefined);
    TestBed.configureTestingModule({ providers: [provideDuckDB()] });
    const duckdb = TestBed.inject(DuckDB);

    await expect(duckdb.query(sql`SELECT 1`)).rejects.toMatchObject({
      name: 'DuckDBStartError',
      code: 'not-in-browser',
    });
    expect(duckdb.error()?.code).toBe('not-in-browser');
    vi.unstubAllGlobals();
  });

  it('rejects with the abort reason once the signal aborts', async () => {
    const { duckdb } = setup();
    const controller = new AbortController();

    const pending = duckdb.query(sql`SELECT 1`, { signal: controller.signal });
    controller.abort(new DOMException('Superseded', 'AbortError'));

    await expect(pending).rejects.toThrow('Superseded');
  });

  it('does not start DuckDB for a query whose signal has already aborted', async () => {
    const { duckdb, instantiate } = setup();

    await expect(
      duckdb.query(sql`SELECT 1`, { signal: AbortSignal.abort() }),
    ).rejects.toThrow();
    expect(instantiate).not.toHaveBeenCalled();
  });

  it('exposes the database and the shared connection', async () => {
    const { duckdb, calls } = setup();

    const connection = await duckdb.connection();
    await connection.query(
      `CREATE OR REPLACE TEMP TABLE shared_tmp AS SELECT 1 AS a`,
    );

    // Temporary tables live on one connection, so this only works if queries share it.
    await expect(duckdb.query(sql`SELECT a FROM shared_tmp`)).resolves.toEqual([
      { a: 1 },
    ]);
    await expect(duckdb.database()).resolves.toBeDefined();
    expect(calls.connects).toBe(1);
  });

  it('leaves a database from instantiate running when its injector is destroyed, and closes its own connection', async () => {
    const engine = nodeDuckDB(blocking);
    const parent = TestBed.inject(EnvironmentInjector);
    const child = createEnvironmentInjector(
      [provideDuckDB({ instantiate: async () => engine.db })],
      parent,
    );
    const duckdb = child.get(DuckDB);
    await duckdb.query(sql`SELECT 1`);

    child.destroy();

    await vi.waitFor(() => expect(engine.calls.closedConnections).toBe(1));
    expect(engine.calls.terminated).toBe(false);
    const error = await duckdb.query(sql`SELECT 1`).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(DuckkitError);
    expect(error).toMatchObject({
      code: 'destroyed',
      message: expect.stringMatching(/after its injector was destroyed/),
    });
  });

  /** An engine whose queries wait, as in a busy worker, until the test lets them finish. */
  function busyEngine() {
    const { db, calls } = nodeDuckDB(blocking);
    const sent: { text: string; finish(): void }[] = [];
    const wait = (text: string) =>
      new Promise<void>((finish) => sent.push({ text, finish }));
    const connect = db.connect.bind(db);
    db.connect = async () => {
      const connection = await connect();
      const { query, prepare } = connection;
      connection.query = async (text: string) => {
        if (!text.startsWith('SET')) await wait(text);
        return query(text);
      };
      connection.prepare = async (text: string) => {
        await wait(`prepare ${text}`);
        return prepare(text);
      };
      return connection;
    };
    return { db, calls, sent };
  }

  it('never sends a query that is aborted while it waits for its turn', async () => {
    const { db, sent } = busyEngine();
    const { duckdb } = setup({ instantiate: async () => db });
    const controller = new AbortController();

    const first = duckdb.query(sql`SELECT 1 AS a`);
    const superseded = duckdb.query(sql`SELECT 2 AS a`, {
      signal: controller.signal,
    });
    const last = duckdb.query(sql`SELECT 3 AS a`);
    await vi.waitFor(() => expect(sent).toHaveLength(1));

    controller.abort(new Error('Superseded'));
    await expect(superseded).rejects.toThrow('Superseded');

    sent[0].finish();
    await expect(first).resolves.toEqual([{ a: 1 }]);
    await vi.waitFor(() => expect(sent).toHaveLength(2));
    sent[1].finish();
    await expect(last).resolves.toEqual([{ a: 3 }]);
    expect(sent.map((s) => s.text)).toEqual(['SELECT 1 AS a', 'SELECT 3 AS a']);
  });

  it('does not run a statement that is aborted while it is prepared, and closes it', async () => {
    const { db, calls, sent } = busyEngine();
    const { duckdb } = setup({ instantiate: async () => db });
    const controller = new AbortController();

    const pending = duckdb.query(sql`SELECT ${1} AS a`, {
      signal: controller.signal,
    });
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    controller.abort(new Error('Superseded'));
    await expect(pending).rejects.toThrow('Superseded');

    sent[0].finish();
    await vi.waitFor(() => expect(calls.closedStatements).toBe(1));
    expect(calls.prepared).toEqual([]);
  });

  it('goes on with the next query after one that fails', async () => {
    const { duckdb } = setup();

    const failed = duckdb.query(sql`SELECT nope`);
    const next = duckdb.query(sql`SELECT 1 AS a`);

    await expect(failed).rejects.toBeInstanceOf(SqlQueryError);
    await expect(next).resolves.toEqual([{ a: 1 }]);
  });

  it('rejects running and waiting queries when the worker fails, and starts again on the next', async () => {
    const dead = busyEngine();
    const worker = new AbortController();
    WORKER_FAILURES.set(dead.db, worker);
    const init = vi.fn();
    const instantiate = vi
      .fn<() => Promise<AsyncDuckDB>>()
      .mockResolvedValueOnce(dead.db)
      .mockResolvedValue(nodeDuckDB(blocking).db);
    const { duckdb } = setup({ instantiate, init });

    const running = duckdb.query(sql`SELECT 1`);
    const waiting = duckdb.query(sql`SELECT 2`);
    // Asked for as soon as the first rejects, as a retry would be.
    const retried = running.catch(() => duckdb.query(sql`SELECT 3 AS a`));
    await vi.waitFor(() => expect(dead.sent).toHaveLength(1));
    expect(duckdb.status()).toBe('ready');

    const failed = new DuckkitError('worker-failed', 'out of memory');
    worker.abort(failed);
    expect(duckdb.status()).toBe('error');
    expect(duckdb.error()).toBe(failed);

    await expect(running).rejects.toBe(failed);
    await expect(waiting).rejects.toBe(failed);
    await expect(retried).resolves.toEqual([{ a: 3 }]);
    expect(duckdb.status()).toBe('ready');
    expect(duckdb.error()).toBeUndefined();
    expect(init).toHaveBeenCalledTimes(2);
  });

  it('fails the start when the worker fails while init waits for it', async () => {
    const { db } = nodeDuckDB(blocking);
    const worker = new AbortController();
    WORKER_FAILURES.set(db, worker);
    const init = vi.fn(() => new Promise(() => undefined));
    const { duckdb } = setup({ instantiate: async () => db, init });

    const pending = duckdb.query(sql`SELECT 1`);
    await vi.waitFor(() => expect(init).toHaveBeenCalled());
    const failed = new DuckkitError('worker-failed', 'out of memory');
    worker.abort(failed);

    await expect(pending).rejects.toMatchObject({
      code: 'start-failed',
      cause: failed,
    });
    expect(duckdb.status()).toBe('error');
  });

  it('rejects the queries still running when its injector is destroyed', async () => {
    const { db, sent } = busyEngine();
    const child = createEnvironmentInjector(
      [provideDuckDB({ instantiate: async () => db })],
      TestBed.inject(EnvironmentInjector),
    );
    const duckdb = child.get(DuckDB);
    const running = duckdb.query(sql`SELECT 1`);
    const waiting = duckdb.query(sql`SELECT 2`);
    await vi.waitFor(() => expect(sent).toHaveLength(1));

    child.destroy();

    await expect(running).rejects.toMatchObject({ code: 'destroyed' });
    await expect(waiting).rejects.toMatchObject({ code: 'destroyed' });
  });

  it('does not change status or error when the worker fails after destroy', async () => {
    const worker = new AbortController();
    const { db } = nodeDuckDB(blocking);
    WORKER_FAILURES.set(db, worker);
    const child = createEnvironmentInjector(
      [provideDuckDB({ instantiate: async () => db })],
      TestBed.inject(EnvironmentInjector),
    );
    const duckdb = child.get(DuckDB);
    await duckdb.query(sql`SELECT 1`);
    expect(duckdb.status()).toBe('ready');

    child.destroy();
    worker.abort(new DuckkitError('worker-failed', 'late crash'));
    expect(duckdb.status()).toBe('ready');
    expect(duckdb.error()).toBeUndefined();
  });

  it('does not run init when its injector is destroyed while DuckDB starts', async () => {
    const { db, calls } = nodeDuckDB(blocking);
    let arrive: (db: AsyncDuckDB) => void = () => undefined;
    const init = vi.fn();
    const child = createEnvironmentInjector(
      [
        provideDuckDB({
          instantiate: () => new Promise((resolve) => (arrive = resolve)),
          init,
        }),
      ],
      TestBed.inject(EnvironmentInjector),
    );
    const pending = child.get(DuckDB).query(sql`SELECT 1`);

    child.destroy();
    await expect(pending).rejects.toMatchObject({ code: 'destroyed' });

    arrive(db);
    await new Promise((resolve) => setTimeout(resolve));
    expect(init).not.toHaveBeenCalled();
    expect(calls.connects).toBe(0);
  });

  it('gives each provideDuckDB() scope its own database', () => {
    const root = setup().duckdb;
    const child = createEnvironmentInjector(
      [provideDuckDB({})],
      TestBed.inject(EnvironmentInjector),
    );

    expect(child.get(DuckDB)).not.toBe(root);
    child.destroy();
  });

  it('throws where no provideDuckDB() is in scope, rather than start an empty database', () => {
    TestBed.configureTestingModule({});

    // Once: Angular reports a second inject() after a failed one as a circular dependency.
    let error: unknown;
    try {
      TestBed.inject(DuckDB);
    } catch (thrown) {
      error = thrown;
    }
    expect(error).toBeInstanceOf(DuckkitError);
    expect(error).toMatchObject({
      code: 'no-provider',
      message: expect.stringMatching(/Add provideDuckDB\(\)/),
    });
  });

  describe('transaction() and notifyChanged()', () => {
    it('commits parameterized writes on a dedicated connection and notifies changes after COMMIT', async () => {
      const { duckdb, calls } = setup({
        init: ({ connection }) =>
          connection.query(
            'CREATE OR REPLACE TABLE accounts (id INTEGER, balance INTEGER)',
          ),
      });
      await duckdb.exec(sql`INSERT INTO accounts VALUES (1, 100), (2, 50)`);
      const before = duckdb.tableVersion('accounts');

      const total = await duckdb.transaction(
        async (tx) => {
          await tx.exec(
            sql`UPDATE accounts SET balance = balance - ${25} WHERE id = ${1}`,
          );
          await tx.exec(
            sql`UPDATE accounts SET balance = balance + ${25} WHERE id = ${2}`,
          );
          // Not yet notified before COMMIT.
          expect(duckdb.tableVersion('accounts')).toBe(before);
          const rows = await tx.query<{ balance: number }>(
            sql`SELECT sum(balance)::INTEGER AS balance FROM accounts`,
          );
          return rows[0]?.balance;
        },
        { changes: ['accounts'] },
      );

      expect(total).toBe(150);
      expect(duckdb.tableVersion('accounts')).toBe(before + 1);
      expect(await duckdb.query(sql`FROM accounts ORDER BY id`)).toEqual([
        { id: 1, balance: 75 },
        { id: 2, balance: 75 },
      ]);
      expect(calls.connects).toBe(2);
      await vi.waitFor(() => expect(calls.closedConnections).toBe(1));
    });

    it('rolls back without notifying changes when the callback throws, and rejects late tx calls', async () => {
      const { duckdb, calls } = setup({
        init: ({ connection }) =>
          connection.query(
            'CREATE OR REPLACE TABLE accounts (id INTEGER, balance INTEGER)',
          ),
      });
      await duckdb.exec(sql`INSERT INTO accounts VALUES (1, 100)`);
      const before = duckdb.tableVersion('accounts');
      let leaked!: Parameters<Parameters<DuckDB['transaction']>[0]>[0];

      await expect(
        duckdb.transaction(
          async (tx) => {
            leaked = tx;
            await tx.exec(
              sql`UPDATE accounts SET balance = ${0} WHERE id = ${1}`,
            );
            throw new Error('stop');
          },
          { changes: ['accounts'] },
        ),
      ).rejects.toThrow('stop');

      expect(duckdb.tableVersion('accounts')).toBe(before);
      expect(await duckdb.query(sql`FROM accounts`)).toEqual([
        { id: 1, balance: 100 },
      ]);
      await expect(leaked.exec(sql`SELECT 1`)).rejects.toThrow('already ended');
      await vi.waitFor(() => expect(calls.closedConnections).toBe(1));
    });

    it('wraps failed statements in SqlQueryError and rolls back', async () => {
      const { duckdb } = setup({
        init: ({ connection }) =>
          connection.query('CREATE OR REPLACE TABLE items (id INTEGER)'),
      });
      await expect(
        duckdb.transaction(async (tx) => {
          await tx.exec(sql`INSERT INTO items VALUES (1)`);
          await tx.query(sql`SELECT missing_col FROM items`);
        }),
      ).rejects.toBeInstanceOf(SqlQueryError);
      expect(await duckdb.query(sql`FROM items`)).toEqual([]);
    });

    it('supports notifyChanged() for named and all tables', () => {
      const { duckdb } = setup();
      const orders = duckdb.tableVersion('orders');
      const schema = duckdb.schemaVersion();
      duckdb.notifyChanged(['orders']);
      expect(duckdb.tableVersion('orders')).toBe(orders + 1);
      expect(duckdb.schemaVersion()).toBe(schema + 1);
      duckdb.notifyChanged();
      expect(duckdb.tableVersion('orders')).toBe(orders + 2);
      expect(duckdb.schemaVersion()).toBe(schema + 2);
    });
  });

  describe('lastLoadedAt() and isRefreshing()', () => {
    it('tracks initial load time and overlapping refreshes', async () => {
      let releaseFirst!: () => void;
      let releaseSecond!: () => void;
      let calls = 0;
      const csv = (v: number) => ({
        data: new TextEncoder().encode(`v\n${v}\n`),
        format: 'csv' as const,
      });
      const { duckdb } = setup({
        tables: {
          metrics: () => {
            calls += 1;
            if (calls === 1) return csv(1);
            if (calls === 2)
              return new Promise((resolve) => {
                releaseFirst = () => resolve(csv(2));
              });
            return new Promise((resolve) => {
              releaseSecond = () => resolve(csv(3));
            });
          },
        },
      });

      const loadedAt = duckdb.lastLoadedAt('metrics');
      const refreshing = duckdb.isRefreshing('metrics');
      expect(duckdb.lastLoadedAt('METRICS')).toBe(loadedAt);
      expect(loadedAt()).toBeUndefined();
      expect(refreshing()).toBe(false);

      await duckdb.query(sql`FROM metrics`);
      const firstTime = loadedAt();
      expect(typeof firstTime).toBe('number');
      expect(refreshing()).toBe(false);

      const r1 = duckdb.refresh('metrics');
      expect(refreshing()).toBe(true);
      await vi.waitFor(() => expect(releaseFirst).toBeDefined());

      const r2 = duckdb.refresh('metrics');
      expect(refreshing()).toBe(true);
      await vi.waitFor(() => expect(releaseSecond).toBeDefined());

      releaseFirst();
      await r1;
      expect(refreshing()).toBe(true);

      releaseSecond();
      await r2;
      expect(refreshing()).toBe(false);
      expect(loadedAt()! >= firstTime!).toBe(true);
      expect(await duckdb.query(sql`FROM metrics`)).toEqual([{ v: 3 }]);
    });

    it('clears isRefreshing() and keeps lastLoadedAt() when a refresh fails', async () => {
      let n = 0;
      const { duckdb } = setup({
        tables: {
          items: () => {
            if (++n > 1) throw new Error('offline');
            return {
              data: new TextEncoder().encode('a\n1\n'),
              format: 'csv' as const,
            };
          },
        },
      });
      await duckdb.query(sql`FROM items`);
      const before = duckdb.lastLoadedAt('items')();
      await expect(duckdb.refresh('items')).rejects.toMatchObject({
        code: 'refresh-failed',
      });
      expect(duckdb.isRefreshing('items')()).toBe(false);
      expect(duckdb.lastLoadedAt('items')()).toBe(before);
    });
  });
});
