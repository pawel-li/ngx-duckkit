import {
  ApplicationRef,
  EnvironmentInjector,
  createEnvironmentInjector,
  signal,
} from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  nodeDuckDB,
  startBlockingDuckDB,
  startWorkerDuckDB,
} from '@ngx-duckkit/testing';
import { DuckDB, provideDuckDB, sql } from 'ngx-duckkit';
import { sqlRunner } from './runner';

// DuckDB alone takes seconds to start in a worker on a busy machine.
vi.setConfig({ testTimeout: 30_000 });

describe('sqlRunner', () => {
  let blocking: Awaited<ReturnType<typeof startBlockingDuckDB>>;
  beforeAll(async () => {
    blocking = await startBlockingDuckDB();
  });

  let calls: ReturnType<typeof nodeDuckDB>['calls'];
  beforeEach(() => {
    const node = nodeDuckDB(blocking);
    calls = node.calls;
    TestBed.configureTestingModule({
      providers: [
        provideDuckDB({
          instantiate: async () => node.db,
          init: ({ connection }) =>
            connection.query('CREATE OR REPLACE TABLE ducks (name VARCHAR)'),
        }),
      ],
    });
  });

  const settled = () => TestBed.inject(ApplicationRef).whenStable();
  const create = (limit?: () => number | undefined) =>
    TestBed.runInInjectionContext(() => sqlRunner({ limit }));

  it('is idle, and does not start DuckDB, until something runs', async () => {
    const runner = create();
    await settled();

    expect(runner.rows.status()).toBe('idle');
    expect(runner.error()).toBeUndefined();
    expect(calls.connects).toBe(0);
  });

  it('runs text, and the next text after it', async () => {
    const runner = create();
    runner.run('SELECT 1 AS n');
    await settled();
    expect(runner.rows.value()).toEqual([{ n: 1 }]);

    runner.run({ text: 'SELECT 2 AS n', from: 10 });
    await settled();
    expect(runner.rows.value()).toEqual([{ n: 2 }]);
  });

  it('runs the same text again, so that a second INSERT inserts', async () => {
    const runner = create();
    for (let i = 0; i < 2; i++) {
      runner.run("INSERT INTO ducks VALUES ('Mallard')");
      await settled();
    }
    const rows = await TestBed.inject(DuckDB).query(sql`FROM ducks`);
    expect(rows).toHaveLength(2);
  });

  it('ignores blank text, and keeps the rows it has', async () => {
    const runner = create();
    runner.run('SELECT 1 AS n');
    await settled();
    runner.run(' -- nothing\n;');
    await settled();
    expect(runner.rows.value()).toEqual([{ n: 1 }]);
  });

  it('limits the rows, and says so; a new limit runs the query again', async () => {
    const limit = signal<number | undefined>(3);
    const runner = create(limit);
    runner.run('SELECT i FROM range(5) t(i)');
    await settled();
    expect(runner.rows.value()).toHaveLength(3);
    expect(runner.limited()).toBe(true);

    limit.set(10);
    await settled();
    expect(runner.rows.value()).toHaveLength(5);
    expect(runner.limited()).toBe(false);
  });

  it('does not run a statement that writes again when the limit changes', async () => {
    const limit = signal<number | undefined>(3);
    const runner = create(limit);
    runner.run("INSERT INTO ducks VALUES ('Teal'); FROM ducks");
    await settled();
    limit.set(10);
    await settled();
    const rows = await TestBed.inject(DuckDB).query(sql`FROM ducks`);
    expect(rows).toHaveLength(1);
  });

  it.each([undefined, 100])(
    'gives the place of an error in the editor, with the limit %s',
    async (limit) => {
      const runner = create(() => limit);
      const text = 'SELECT 1;\nSELECT nope\nFROM ducks';
      runner.run({ text, from: 20 });
      await settled();

      expect(runner.error()?.position).toBe(20 + text.indexOf('nope'));
      expect(runner.error()?.message).toContain('"nope" not found');
      // The line DuckDB points at would show the limit we added.
      expect(runner.error()?.message).not.toContain('LINE');
      expect(runner.limited()).toBe(false);
    },
  );

  it('runs several statements, and gives the rows of the last one', async () => {
    const runner = create(() => 2);
    runner.run(`
      SELECT 'first' AS n;
      INSERT INTO ducks VALUES ('Teal'), ('Eider'), ('Smew');
      SELECT name AS n FROM ducks ORDER BY name;`);
    await settled();
    expect(runner.rows.value()).toEqual([{ n: 'Eider' }, { n: 'Smew' }]);
  });

  it('stops at the statement that fails, and gives its place', async () => {
    const runner = create();
    const text = "SELECT 1; SELECT nope; INSERT INTO ducks VALUES ('Teal')";
    runner.run(text);
    await settled();
    expect(runner.error()?.position).toBe(text.indexOf('nope'));
    expect(await TestBed.inject(DuckDB).query(sql`FROM ducks`)).toEqual([]);
  });

  it('drops the result of a query when a newer one starts', async () => {
    const runner = create();
    runner.run('SELECT 1 AS n');
    TestBed.tick();
    runner.run('SELECT 2 AS n');
    await settled();
    expect(runner.rows.value()).toEqual([{ n: 2 }]);
  });

  it('clears the error once a query works', async () => {
    const runner = create();
    runner.run('SELEC 1');
    await settled();
    expect(runner.error()?.message).toContain('syntax error');

    runner.run('SELECT 1 AS n');
    await settled();
    expect(runner.error()).toBeUndefined();
    expect(runner.rows.value()).toEqual([{ n: 1 }]);
  });

  it('gives errors that have no place in the text', async () => {
    const runner = create();
    runner.run("SELECT INTERVAL '1 month' AS i");
    await settled();
    expect(runner.error()?.message).toBeTruthy();
    expect(runner.error()?.position).toBeUndefined();
  });

  it('rolls back a transaction the text leaves open, and says so', async () => {
    const runner = create();
    const duckdb = TestBed.inject(DuckDB);
    runner.run("BEGIN; INSERT INTO ducks VALUES ('Teal')");
    await settled();
    expect(runner.error()?.message).toContain('COMMIT');

    // What the app writes after it is not part of that transaction.
    await duckdb.query(sql`INSERT INTO ducks VALUES ('Eider')`);
    await expect(duckdb.query(sql`ROLLBACK`)).rejects.toThrow(
      'no transaction is active',
    );
    expect(await duckdb.query(sql`FROM ducks`)).toEqual([{ name: 'Eider' }]);
  });

  it('rolls back when a statement in a transaction fails, and gives its error', async () => {
    const runner = create();
    runner.run('START TRANSACTION; SELECT nope');
    await settled();
    expect(runner.error()?.message).toContain('nope');
    await expect(TestBed.inject(DuckDB).query(sql`ROLLBACK`)).rejects.toThrow(
      'no transaction is active',
    );
  });

  it('keeps what a transaction commits', async () => {
    const runner = create();
    runner.run("BEGIN; INSERT INTO ducks VALUES ('Teal'); COMMIT; FROM ducks");
    await settled();
    expect(runner.error()).toBeUndefined();
    expect(runner.rows.value()).toEqual([{ name: 'Teal' }]);
  });

  it('keeps what the app does out of a transaction of the text', async () => {
    const runner = create();
    const duckdb = TestBed.inject(DuckDB);
    await duckdb.query(sql`SELECT 1`);

    // The app writes while the text runs. It must not be rolled back with the text.
    runner.run("BEGIN; INSERT INTO ducks VALUES ('text'); SELECT 1; ROLLBACK");
    await Promise.all(
      Array.from({ length: 4 }, async (_, i) => {
        for (let turn = 0; turn < i * 3; turn++) await Promise.resolve();
        await duckdb.query(sql`INSERT INTO ducks VALUES (${`app ${i}`})`);
      }),
    );
    await settled();
    expect(runner.error()).toBeUndefined();
    expect(await duckdb.query(sql`SELECT count(*) AS n FROM ducks`)).toEqual([
      { n: 4 },
    ]);
  });

  it('does not make queries of the app fail when a transaction of the text does', async () => {
    const runner = create();
    const duckdb = TestBed.inject(DuckDB);
    await duckdb.query(
      sql`CREATE OR REPLACE TABLE one (id INTEGER PRIMARY KEY)`,
    );
    runner.run(
      'BEGIN; INSERT INTO one VALUES (1); INSERT INTO one VALUES (1); COMMIT',
    );
    // One after the other, so that one waits at each step of the text.
    const failed: unknown[] = [];
    TestBed.tick();
    for (let i = 0; i < 50; i++) {
      await duckdb.query(sql`SELECT 1`).catch((error) => failed.push(error));
    }
    await settled();
    expect(runner.error()?.message).toContain('Constraint Error');
    expect(failed).toEqual([]);
  });

  it('does not end a transaction that the app began', async () => {
    const runner = create();
    const duckdb = TestBed.inject(DuckDB);
    await duckdb.query(sql`BEGIN`);
    await duckdb.query(sql`INSERT INTO ducks VALUES ('app')`);
    runner.run('BEGIN');
    await settled();
    expect(runner.error()?.message).toContain('COMMIT');
    await duckdb.query(sql`COMMIT`);
    expect(await duckdb.query(sql`FROM ducks`)).toHaveLength(1);
  });

  it('is limited only when there are more rows', async () => {
    const runner = create(() => 3);
    runner.run('FROM range(3)');
    await settled();
    expect(runner.rows.value()).toHaveLength(3);
    expect(runner.limited()).toBe(false);

    runner.run('FROM range(4)');
    await settled();
    expect(runner.rows.value()).toHaveLength(3);
    expect(runner.limited()).toBe(true);
  });

  it('rejects a negative limit instead of running LIMIT 0', async () => {
    const runner = create(() => -1);
    const before = calls.queries.length;
    runner.run('FROM range(4)');
    await settled();
    expect(runner.rows.error()).toBeInstanceOf(RangeError);
    expect(runner.error()?.message).toContain('whole number from 0');
    expect(runner.limited()).toBe(false);
    expect(calls.queries.slice(before)).toEqual([]);
  });

  it('keeps USE, SET and temporary tables to itself, for its next runs too', async () => {
    const runner = create();
    const duckdb = TestBed.inject(DuckDB);
    const last = async (text: string) => {
      runner.run(text);
      await settled();
      expect(runner.error()).toBeUndefined();
      return runner.rows.value();
    };
    await last(`
      ATTACH IF NOT EXISTS ':memory:' AS other;
      USE other;
      -- One that a plain SET changes for every connection.
      SET default_collation = 'NOCASE';
      CREATE TEMP TABLE mine AS SELECT 1 AS n`);

    expect(
      await last("SELECT current_database() AS d, 'a' = 'A' AS same"),
    ).toEqual([{ d: 'other', same: true }]);
    expect(await last('FROM mine')).toEqual([{ n: 1 }]);
    // The app's table without its database, and its own settings.
    expect(
      await duckdb.query(
        sql`SELECT count(*) AS n, current_database() AS d, 'a' = 'A' AS same FROM ducks`,
      ),
    ).toEqual([{ n: 0, d: 'memory', same: false }]);
  });

  it('shares tables with the app, and gives back its connection', async () => {
    const injector = createEnvironmentInjector(
      [],
      TestBed.inject(EnvironmentInjector),
    );
    const runner = sqlRunner({ injector });
    const duckdb = TestBed.inject(DuckDB);
    await duckdb.query(sql`INSERT INTO ducks VALUES ('app')`);
    runner.run("INSERT INTO ducks VALUES ('text'); FROM ducks");
    await settled();
    expect(runner.rows.value()).toHaveLength(2);
    expect(await duckdb.query(sql`FROM ducks`)).toHaveLength(2);

    expect(calls.closedConnections).toBe(0);
    injector.destroy();
    await vi.waitUntil(() => calls.closedConnections === 1);
    await duckdb.query(sql`FROM ducks`);
  });

  it('finishes statements that write when a newer run starts, then runs that', async () => {
    const runner = create();
    runner.run(
      "INSERT INTO ducks VALUES ('a'); INSERT INTO ducks VALUES ('b'); INSERT INTO ducks VALUES ('c')",
    );
    TestBed.tick();
    // Right after the first INSERT is sent.
    for (let i = 0; i < 1000 && !calls.queries.at(-1)?.includes("'a'"); i++) {
      await Promise.resolve();
    }
    expect(calls.queries.at(-1)).toContain("'a'");
    runner.run('SELECT count(*) AS n FROM ducks');
    TestBed.tick();
    await settled();
    expect(runner.rows.value()).toEqual([{ n: 3 }]);
  });

  it('runs every text that writes, also one replaced before its turn', async () => {
    const runner = create();
    // Not started yet when the next one comes.
    runner.run("INSERT INTO ducks VALUES ('Teal')");
    runner.run("INSERT INTO ducks VALUES ('Mallard')");
    TestBed.tick();
    // Started, but waiting for the ones before it.
    runner.run("INSERT INTO ducks VALUES ('Eider')");
    TestBed.tick();
    runner.run('SELECT nope');
    TestBed.tick();
    runner.run('FROM ducks');
    await settled();

    expect(runner.rows.value()).toEqual([
      { name: 'Teal' },
      { name: 'Mallard' },
      { name: 'Eider' },
    ]);
  });

  describe('tells the app what may have changed', () => {
    /** Counts how often it says so for a text. */
    async function told(text: string) {
      const duckdb = TestBed.inject(DuckDB);
      const before = duckdb.schemaVersion();
      const runner = create();
      runner.run(text);
      await settled();
      return {
        times: duckdb.schemaVersion() - before,
        failed: runner.error() !== undefined,
      };
    }
    const INSERT = "INSERT INTO ducks VALUES ('Teal')";

    it.each([
      ['a write', INSERT],
      ['several writes', `${INSERT}; ${INSERT}; ${INSERT}; FROM ducks`],
      ['a new table', 'CREATE OR REPLACE TABLE ponds (i INTEGER)'],
      ['a write with RETURNING', `${INSERT} RETURNING name`],
      ['EXPLAIN ANALYZE, which writes', `EXPLAIN ANALYZE ${INSERT}`],
      ['a transaction', `BEGIN; ${INSERT}; ${INSERT}; COMMIT`],
      ['a transaction that ends with END', `BEGIN; ${INSERT}; END`],
      ['a write before one undone', `${INSERT}; BEGIN; ${INSERT}; ROLLBACK`],
      ['a write after one undone', `BEGIN; ${INSERT}; ROLLBACK; ${INSERT}`],
      [
        'one transaction kept, and one undone',
        `BEGIN; ${INSERT}; COMMIT; BEGIN; ${INSERT}; ROLLBACK`,
      ],
    ])('once, after %s', async (_, text) => {
      expect(await told(text)).toEqual({ times: 1, failed: false });
    });

    it.each([
      ['fails later', `${INSERT}; SELECT nope`],
      ['fails to write later', `${INSERT}; INSERT INTO nowhere VALUES (1)`],
      ['fails after a COMMIT', `BEGIN; ${INSERT}; COMMIT; SELECT nope`],
      ['leaves a transaction open later', `${INSERT}; BEGIN; ${INSERT}`],
      [
        'writes, but with columns that cannot be rows',
        `${INSERT} RETURNING name AS a, name AS a`,
      ],
    ])('once, after a text that %s', async (_, text) => {
      expect(await told(text)).toEqual({ times: 1, failed: true });
    });

    it.each([
      ['only reads', 'SELECT 1; FROM ducks', false],
      ['undoes it', `BEGIN; ${INSERT}; ROLLBACK`, false],
      ['undoes it with ABORT', `BEGIN; ${INSERT}; ABORT`, false],
      ['only reads in a transaction', 'BEGIN; FROM ducks; COMMIT', false],
      ['cannot write', 'INSERT INTO nowhere VALUES (1)', true],
      ['has a mistake', 'INSRT INTO ducks', true],
      ['has no COMMIT', `BEGIN; ${INSERT}`, true],
      ['fails in a transaction', `BEGIN; ${INSERT}; SELECT nope`, true],
    ])('not after a text that %s', async (_, text, failed) => {
      expect(await told(text)).toEqual({ times: 0, failed });
    });
  });

  it('does not blame a bracket that is not in the text', async () => {
    const runner = create(() => 10);
    runner.run('SELECT 1 +');
    await settled();
    expect(runner.error()).toEqual({
      message: 'Parser Error: syntax error at end of input',
      position: 10,
    });
    // This one is.
    runner.run('SELECT 1)');
    await settled();
    expect(runner.error()?.message).toContain('near ")"');
  });

  it.each([undefined, 10])(
    'shows two columns with the same name, as of a join, with the limit %s',
    async (limit) => {
      const runner = create(() => limit);
      runner.run(
        'SELECT * FROM (VALUES (2, 7), (1, 8)) a(id, b) JOIN (VALUES (7), (8)) b(id) ON a.b = b.id ORDER BY a.id DESC',
      );
      await settled();
      expect(runner.error()).toBeUndefined();
      expect(runner.rows.value()).toEqual([
        { id: 2, b: 7, id_1: 7 },
        { id: 1, b: 8, id_1: 8 },
      ]);
      expect(runner.limited()).toBe(false);
    },
  );

  it.each(
    ["SELECT 'abc", 'SELECT "abc', 'SELECT $$abc', 'SELECT 1 +'].flatMap(
      (text) => [
        [text, 10],
        [text, undefined],
      ],
    ) as [string, number | undefined][],
  )(
    'does not quote a limit that is not in the text: %s, with the limit %s',
    async (text, limit) => {
      const runner = create(() => limit);
      runner.run(text);
      await settled();
      expect(runner.error()?.message).toContain('Parser Error');
      expect(runner.error()?.message).not.toContain('LIMIT');
    },
  );

  it('never runs what is in a comment, also after a comment with a quote', async () => {
    const runner = create(() => 10);
    runner.run("INSERT INTO ducks VALUES ('Teal')");
    await settled();
    runner.run("/* don't */ SELECT 1 AS n -- old; DROP TABLE ducks");
    await settled();
    expect(runner.rows.value()).toEqual([{ n: 1 }]);
    runner.run('FROM ducks');
    await settled();
    expect(runner.rows.value()).toEqual([{ name: 'Teal' }]);
  });

  it('gives an error for a limit that is not a whole number', async () => {
    const runner = create(() => 1.5);
    runner.run('SELECT 1');
    await settled();
    expect(runner.error()?.message).toContain('whole number');
    expect(runner.limited()).toBe(false);
  });

  it.each([NaN, Infinity, -Infinity])(
    'refuses a non-finite limit of %s',
    async (badLimit) => {
      const runner = create(() => badLimit);
      runner.run('SELECT 1');
      await settled();
      expect(runner.rows.error()).toBeInstanceOf(RangeError);
      expect(runner.limited()).toBe(false);
    },
  );

  describe('columns', () => {
    const run = async (
      runner: ReturnType<typeof create>,
      text: string,
    ): Promise<string[]> => {
      runner.run(text);
      await settled();
      expect(runner.error()).toBeUndefined();
      return runner.columns().map(({ name, type }) => `${name} ${type}`);
    };

    it('are there also without rows, and in the order of the query', async () => {
      const runner = create(() => 10);
      expect(runner.columns()).toEqual([]);
      expect(
        await run(
          runner,
          `SELECT DATE '2024-01-02' AS d, 1 AS "1", 'x' AS s WHERE false`,
        ),
      ).toEqual(['d date', '1 number', 's string']);
      expect(runner.rows.value()).toEqual([]);
    });

    it('are there when the result is cut at the limit, also to nothing', async () => {
      const limit = signal(2);
      const runner = create(limit);
      expect(await run(runner, 'FROM range(5) t(i)')).toEqual(['i number']);
      expect(runner.limited()).toBe(true);
      limit.set(0);
      await settled();
      expect(runner.rows.value()).toEqual([]);
      expect(runner.limited()).toBe(true);
      expect(runner.columns()).toEqual([{ name: 'i', type: 'number' }]);
    });

    it('are the same whether or not the result is streamed', async () => {
      const runner = create();
      const e = `'a'::ENUM('a', 'b')`;
      for (const where of ['', ' WHERE false']) {
        expect(await run(runner, `SELECT ${e} AS e, 1 AS n${where}`)).toEqual([
          'e string',
          'n number',
        ]);
        expect(calls.queries.at(-1)).toContain('::VARCHAR');
        // Not streamed, as the ENUM is inside a list.
        expect(await run(runner, `SELECT [${e}] AS l, 1 AS n${where}`)).toEqual(
          ['l list', 'n number'],
        );
      }
      expect(await run(runner, 'EXPLAIN SELECT 1')).toEqual([
        'explain_key string',
        'explain_value string',
      ]);
      expect(await run(runner, 'PRAGMA table_info(ducks)')).toContain(
        'name string',
      );
    });

    it('are those of the last statement, also when it writes', async () => {
      const runner = create();
      expect(
        await run(
          runner,
          "SELECT 1 AS a; INSERT INTO ducks VALUES ('Teal'); SELECT name FROM ducks",
        ),
      ).toEqual(['name string']);
      expect(await run(runner, "INSERT INTO ducks VALUES ('Smew')")).toEqual([
        'Count number',
      ]);
      expect(
        await run(
          runner,
          "INSERT INTO ducks VALUES ('Eider') RETURNING name, 1 AS n",
        ),
      ).toEqual(['name string', 'n number']);
    });

    it('go with the rows: none while loading or after an error', async () => {
      const runner = create();
      await run(runner, 'SELECT 1 AS a');
      runner.run('SELECT 2 AS b');
      expect(runner.rows.hasValue()).toBe(false);
      expect(runner.columns()).toEqual([]);
      // Replaced before it ends.
      TestBed.tick();
      expect(await run(runner, "SELECT 'x' AS c")).toEqual(['c string']);

      runner.run('SELECT nope');
      await settled();
      expect(runner.error()).toBeDefined();
      expect(runner.columns()).toEqual([]);
    });

    it('stay while the same query runs again', async () => {
      const runner = create();
      await run(runner, 'FROM ducks');
      await TestBed.inject(DuckDB).query(
        sql`CREATE OR REPLACE TABLE ducks (id INTEGER)`,
      );
      runner.rows.reload();
      expect(runner.rows.status()).toBe('reloading');
      expect(runner.columns()).toEqual([{ name: 'name', type: 'string' }]);
      await settled();
      expect(runner.columns()).toEqual([{ name: 'id', type: 'number' }]);
    });

    it('are not kept for other rows', async () => {
      const runner = create();
      await run(runner, 'SELECT 1 AS a');
      runner.rows.set([{ b: 2 }]);
      expect(runner.columns()).toEqual([]);
      expect(await run(runner, 'SELECT 1 AS a')).toEqual(['a number']);
    });
  });

  describe('cancel()', () => {
    it('makes a run that reads idle, and its result does not appear later', async () => {
      const runner = create();
      runner.run('SELECT 1 AS n');
      await settled();

      runner.run('SELECT 2 AS n');
      TestBed.tick();
      expect(runner.rows.isLoading()).toBe(true);
      runner.cancel();
      expect(runner.rows.status()).toBe('idle');
      // As one that nothing has started yet.
      runner.run('SELECT 3 AS n');
      runner.cancel();

      await settled();
      await TestBed.inject(DuckDB).query(sql`SELECT 1`);
      expect(runner.rows.status()).toBe('idle');
      expect(runner.rows.value()).toBeUndefined();
      expect(runner.error()).toBeUndefined();
      expect(runner.columns()).toEqual([]);
      expect(runner.limited()).toBe(false);

      runner.run('SELECT 4 AS n');
      await settled();
      expect(runner.rows.value()).toEqual([{ n: 4 }]);
    });

    it('does not stop a run that writes', async () => {
      const runner = create();
      runner.run("INSERT INTO ducks VALUES ('Teal'); FROM ducks");
      TestBed.tick();
      runner.cancel();
      await settled();
      expect(runner.rows.value()).toEqual([{ name: 'Teal' }]);
    });

    it('keeps the result, or the error, when nothing runs', async () => {
      const runner = create();
      runner.cancel();
      expect(runner.rows.status()).toBe('idle');
      runner.run('SELECT 1 AS n');
      await settled();
      runner.cancel();
      expect(runner.rows.value()).toEqual([{ n: 1 }]);
      runner.run('SELECT nope');
      await settled();
      runner.cancel();
      expect(runner.error()?.message).toContain('nope');
    });

    it('stops the query in the worker, as a newer run does', async () => {
      const db = await startWorkerDuckDB();
      TestBed.resetTestingModule();
      TestBed.configureTestingModule({
        providers: [provideDuckDB({ instantiate: async () => db })],
      });
      const poll = vi.spyOn(db, 'pollPendingQuery');
      const runner = create(() => 100);
      const endless = async () => {
        poll.mockClear();
        runner.run('SELECT sum(sqrt(i)) FROM range(9000000000000) r(i)');
        TestBed.tick();
        await vi.waitFor(() => expect(poll).toHaveBeenCalled());
      };

      await endless();
      runner.cancel();
      runner.run('SELECT 1 AS n');
      await settled();
      expect(runner.rows.value()).toEqual([{ n: 1 }]);

      await endless();
      runner.run('SELECT 2 AS n');
      await settled();
      expect(runner.rows.value()).toEqual([{ n: 2 }]);
      await db.terminate();
    });
  });

  describe('timeout', () => {
    async function createInWorker() {
      const db = await startWorkerDuckDB();
      TestBed.resetTestingModule();
      TestBed.configureTestingModule({
        providers: [
          provideDuckDB({
            instantiate: async () => db,
            init: ({ connection }) =>
              connection.query('CREATE TABLE ducks (name VARCHAR)'),
          }),
        ],
      });
      const duckdb = TestBed.inject(DuckDB);
      await duckdb.database();
      const runner = TestBed.runInInjectionContext(() =>
        sqlRunner({ limit: () => 100, timeout: 200 }),
      );
      return { db, duckdb, runner };
    }

    it('stops a statement, and does not run those after it', async () => {
      const { db, duckdb, runner } = await createInWorker();
      runner.run(`
        INSERT INTO ducks VALUES ('Teal');
        INSERT INTO ducks SELECT sum(sqrt(i)) FROM range(9000000000000) r(i);
        INSERT INTO ducks VALUES ('Mallard')`);
      await settled();
      expect(runner.rows.error()).toMatchObject({ code: 'query-timeout' });
      expect(runner.error()).toEqual({
        message:
          '[ngx-duckkit] The query took longer than its timeout of 200 ms.',
      });
      await expect(duckdb.query(sql`FROM ducks`)).resolves.toEqual([
        { name: 'Teal' },
      ]);

      runner.run('SELECT 1 AS n');
      await settled();
      expect(runner.rows.value()).toEqual([{ n: 1 }]);
      await db.terminate();
    });

    it('has the error at once where DuckDB goes on, and the next run after that', async () => {
      const { db, duckdb, runner } = await createInWorker();
      const runQuery = db.runQuery.bind(db);
      let goOn: () => void = () => undefined;
      const ran = vi
        .spyOn(db, 'runQuery')
        .mockImplementation(async (id, text) => {
          if (text.includes('slow'))
            await new Promise<void>((resolve) => (goOn = resolve));
          return runQuery(id, text);
        });
      runner.run(`
        BEGIN;
        INSERT INTO ducks VALUES ('slow');
        COMMIT`);
      const before = duckdb.schemaVersion();
      TestBed.tick();
      await vi.waitFor(
        () => {
          TestBed.tick();
          expect(runner.rows.status()).toBe('error');
        },
        { timeout: 10_000 },
      );
      expect(runner.rows.error()).toMatchObject({ code: 'query-timeout' });
      const texts = () => ran.mock.calls.map(([, text]) => text);
      expect(texts()).not.toContain('ROLLBACK');
      // It is not known yet whether something has changed.
      expect(duckdb.schemaVersion()).toBe(before);

      runner.run('FROM ducks');
      TestBed.tick();
      goOn();
      await settled();
      expect(duckdb.schemaVersion()).toBe(before);
      expect(runner.rows.value()).toEqual([]);
      expect(texts()).toContain('ROLLBACK');
      expect(texts()).not.toContain('COMMIT');
      await db.terminate();
    });
  });

  it('limits and cancels SELECT queries with unreserved DML aliases like delete', async () => {
    const runner = create(() => 5);
    runner.run('SELECT * FROM range(50) AS t(delete)');
    await settled();
    expect(runner.rows.value()).toHaveLength(5);
    expect(runner.limited()).toBe(true);

    runner.run('SELECT * FROM range(50) AS t(delete)');
    runner.cancel();
    await settled();
    expect(runner.rows.status()).toBe('idle');
  });

  it('needs an injection context, or an injector', () => {
    expect(() => sqlRunner()).toThrow(/injection context/);
  });

  describe('query(), toFile(), keepPrevious and readSchema()', () => {
    it('tracks query(), exports full rows including temp tables, and rejects invalid states', async () => {
      const runner = create(() => 1);
      expect(runner.query()).toBeUndefined();
      await expect(runner.toFile('out.csv')).rejects.toThrow(/Run a query/);

      runner.run("INSERT INTO ducks VALUES ('Teal'), ('Mallard')");
      await settled();
      expect(runner.query()).toBe(
        "INSERT INTO ducks VALUES ('Teal'), ('Mallard')",
      );
      await expect(runner.toFile('out.csv')).rejects.toThrow(/returns rows/);

      runner.run(
        'CREATE TEMP TABLE picked AS SELECT name FROM ducks ORDER BY name; SELECT name FROM picked',
      );
      await settled();
      expect(runner.query()).toBe('SELECT name FROM picked');
      expect(runner.rows.value()).toEqual([{ name: 'Mallard' }]);
      expect(runner.limited()).toBe(true);

      const file = await runner.toFile('picked.csv');
      expect(file.name).toBe('picked.csv');
      const text = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(reader.error);
        reader.readAsText(file);
      });
      expect(text).toBe('name\nMallard\nTeal\n');
    });

    it('keeps previous rows, columns, and limited while loading when keepPrevious is true', async () => {
      const runner = TestBed.runInInjectionContext(() =>
        sqlRunner({ limit: () => 1, keepPrevious: true }),
      );
      runner.run('SELECT i FROM range(3) t(i)');
      await settled();
      expect(runner.rows.value()).toEqual([{ i: 0 }]);
      expect(runner.columns()).toEqual([{ name: 'i', type: 'number' }]);
      expect(runner.limited()).toBe(true);

      runner.run("SELECT 'duck' AS name");
      expect(runner.rows.isLoading()).toBe(true);
      expect(runner.rows.value()).toEqual([{ i: 0 }]);
      expect(runner.columns()).toEqual([{ name: 'i', type: 'number' }]);
      expect(runner.limited()).toBe(true);

      await settled();
      expect(runner.rows.value()).toEqual([{ name: 'duck' }]);
      expect(runner.columns()).toEqual([{ name: 'name', type: 'string' }]);
      expect(runner.limited()).toBe(false);

      runner.run("SELECT 'other' AS other");
      TestBed.tick();
      runner.cancel();
      expect(runner.rows.status()).toBe('idle');
      expect(runner.rows.value()).toBeUndefined();
      expect(runner.columns()).toEqual([]);
      expect(runner.limited()).toBe(false);
    });

    it('returns undefined from readSchema() before opening and reads temp tables once open', async () => {
      const runner = create();
      const abort = new AbortController();
      await expect(
        runner.readSchema(sql`SELECT 1 AS ok`, abort.signal),
      ).resolves.toBeUndefined();

      runner.run('CREATE TEMP TABLE temp_ducks AS SELECT 42 AS n');
      await settled();
      await expect(
        runner.readSchema(sql`SELECT n FROM temp_ducks`, abort.signal),
      ).resolves.toEqual([{ n: 42 }]);
    });
  });
});
