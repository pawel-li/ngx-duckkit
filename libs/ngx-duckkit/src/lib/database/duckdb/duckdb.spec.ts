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
  startWorkerDuckDB,
} from '../../../testing/node-duckdb';
import { DuckkitError } from '../../core/errors/errors';
import { SqlResultError } from '../../core/rows/errors';
import { tableToColumns } from '../../core/rows/rows';
import { sql, toSqlQuery } from '../../core/sql/sql';
import { SqlParam } from '../../core/sql/types';
import { WORKER_FAILURES } from '../instantiate/constants';
import { DuckDBStartError } from '../instantiate/errors';
import { DuckDB, provideDuckDB } from './duckdb';
import { SqlQueryError } from './errors';
import { DuckDBInitContext, DuckDBOptions } from './types';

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

  describe('separateConnection', () => {
    it('also streams an ENUM', async () => {
      const { duckdb, calls } = setup();
      const separate = duckdb.separateConnection();
      const query = sql`SELECT 'a'::ENUM('a', 'b') AS e`;
      await expect(separate.query(query)).resolves.toEqual({
        rows: [{ e: 'a' }],
        columns: [{ name: 'e', type: 'string' }],
      });
      expect(calls.queries.at(-1)).toContain('::VARCHAR');
    });

    it('gives the same rows and errors as query(), and the columns', async () => {
      const { duckdb } = setup();
      const separate = duckdb.separateConnection();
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
      ];
      for (const text of texts) {
        const { rows, columns } = await separate.query(toSqlQuery(text));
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
        const thrown = (run: Promise<unknown>) =>
          run.then(
            () => undefined,
            ({ name, code, message, position }) => ({
              name,
              code,
              message,
              position,
            }),
          );
        const error = await thrown(separate.query(toSqlQuery(text)));
        expect(error).toBeDefined();
        expect(error).toEqual(await thrown(duckdb.query(toSqlQuery(text))));
      }
    });

    it('follows the bigint option in the columns too', async () => {
      const { duckdb } = setup({ bigint: 'bigint' });
      const separate = duckdb.separateConnection();
      for (const text of [`SELECT 1::BIGINT AS n`, `CALL range(1, 2)`]) {
        const { rows, columns } = await separate.query(toSqlQuery(text));
        expect(columns[0].type).toBe('bigint');
        expect(typeof rows[0][columns[0].name]).toBe('bigint');
      }
    });

    it('tries nothing in a transaction, which an error ends from DuckDB 2 on', async () => {
      const { duckdb, calls } = setup();
      const separate = duckdb.separateConnection();
      const run = (text: string) => separate.query(toSqlQuery(text));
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
      const { duckdb } = setup();
      const separate = duckdb.separateConnection();
      await separate.query(sql`BEGIN`);
      for (const text of ['SELECT nope', 'SELEC 1']) {
        const query = toSqlQuery(text);
        const [apart, shared] = await Promise.allSettled([
          separate.query(query),
          duckdb.query(query),
        ]);
        expect(apart.status).toBe('rejected');
        expect(apart).toEqual(shared);
        await separate.query(sql`ROLLBACK`);
        await separate.query(sql`START TRANSACTION`);
      }
      await separate.query(sql`ROLLBACK`);
    });

    it('starts with the settings of init, and opens only once', async () => {
      const { duckdb, calls } = setup({
        init: ({ connection }) =>
          connection.query(`
            CREATE SCHEMA IF NOT EXISTS "it's";
            SET search_path = 'it''s';
            SET default_collation = 'NOCASE'`),
      });
      const separate = duckdb.separateConnection();
      expect(calls.connects).toBe(0);
      const query = sql`SELECT current_schema() AS s, 'a' = 'A' AS same`;
      await expect(separate.query(query)).resolves.toMatchObject({
        rows: [{ s: "it's", same: true }],
      });
      await separate.query(query);
      expect(calls.connects).toBe(2);
    });

    it('opens another after the worker failed, and closes with DuckDB', async () => {
      const failure = new AbortController();
      const first = nodeDuckDB(blocking);
      const second = nodeDuckDB(blocking);
      WORKER_FAILURES.set(first.db, failure.signal);
      const starts = [first, second];
      const { duckdb } = setup({
        instantiate: async () => (starts.shift() ?? second).db,
      });
      const separate = duckdb.separateConnection();
      await separate.query(sql`SELECT 1 AS a`);

      failure.abort(new Error('crash'));
      await expect(separate.query(sql`SELECT 2 AS a`)).resolves.toMatchObject({
        rows: [{ a: 2 }],
      });
      expect(second.calls.connects).toBe(2);

      TestBed.resetTestingModule();
      await vi.waitUntil(() => second.calls.closedConnections === 2);
      await expect(separate.query(sql`SELECT 3 AS a`)).rejects.toThrow(
        'destroyed',
      );
    });

    describe('in a worker', () => {
      /** Hours of work, for a test that ends in seconds. */
      const ENDLESS = sql`SELECT sum(sqrt(a.i * b.i)) AS s FROM range(3000000) a(i), range(3000000) b(i)`;

      let db: AsyncDuckDB;
      beforeEach(async () => {
        db = await startWorkerDuckDB();
      });
      afterEach(() => db.terminate());

      /** Starts a query, and waits until DuckDB runs it. */
      async function begin(
        separate: ReturnType<DuckDB['separateConnection']>,
        query = ENDLESS,
      ) {
        const poll = vi.spyOn(db, 'pollPendingQuery');
        const controller = new AbortController();
        const running = separate.query(query, { signal: controller.signal });
        running.catch(() => undefined);
        await vi.waitFor(() => expect(poll).toHaveBeenCalled());
        poll.mockRestore();
        return { running, controller };
      }

      it('stops a query that is aborted, and only then runs the next', async () => {
        const separate = setup({
          instantiate: async () => db,
        }).duckdb.separateConnection();
        for (const text of [
          ENDLESS.text,
          // Not the text as it is, which must not run after all.
          `SELECT 'a'::ENUM('a') AS e, s FROM (${ENDLESS.text})`,
        ]) {
          const { running, controller } = await begin(
            separate,
            toSqlQuery(text),
          );
          const start = vi.spyOn(db, 'startPendingQuery');
          const run = vi.spyOn(db, 'runQuery');
          const cancel = db.cancelPendingQuery.bind(db);
          let stopped = false;
          vi.spyOn(db, 'cancelPendingQuery').mockImplementation(async (id) => {
            expect(start).not.toHaveBeenCalled();
            expect(run).not.toHaveBeenCalled();
            return (stopped = await cancel(id));
          });

          const next = separate.query(sql`SELECT 42 AS a`);
          controller.abort(new Error('stop'));
          await expect(running).rejects.toThrow('stop');
          await expect(next).resolves.toMatchObject({ rows: [{ a: 42 }] });
          expect(stopped).toBe(true);
          expect(run.mock.calls.map(([, sent]) => sent)).toEqual([
            'DESCRIBE SELECT 42 AS a',
          ]);
          vi.restoreAllMocks();
        }
      });

      it('leaves the rows that it has not read yet', async () => {
        const separate = setup({
          instantiate: async () => db,
        }).duckdb.separateConnection();
        const controller = new AbortController();
        const fetch = db.fetchQueryResults.bind(db);
        const spy = vi
          .spyOn(db, 'fetchQueryResults')
          .mockImplementation((id) => {
            controller.abort(new Error('stop'));
            return fetch(id);
          });
        await expect(
          separate.query(sql`FROM range(1000000)`, {
            signal: controller.signal,
          }),
        ).rejects.toThrow('stop');
        await expect(
          separate.query(sql`SELECT 42 AS a`),
        ).resolves.toMatchObject({ rows: [{ a: 42 }] });
        // Of about 500, and two for the second query.
        expect(spy.mock.calls.length).toBeLessThan(10);
      });

      it('leaves a query in a transaction to its end, and the transaction as it is', async () => {
        const separate = setup({
          instantiate: async () => db,
        }).duckdb.separateConnection();
        await separate.query(sql`CREATE TABLE t AS SELECT 1 AS a`);
        await separate.query(sql`BEGIN`);
        await separate.query(sql`INSERT INTO t VALUES (2)`);

        const cancel = vi.spyOn(db, 'cancelPendingQuery');
        const run = vi.spyOn(db, 'runQuery');
        const controller = new AbortController();
        const text = `SELECT sum(sqrt(a.i * b.i)) AS s FROM range(20000) a(i), range(5000) b(i)`;
        const running = separate.query(toSqlQuery(text), {
          signal: controller.signal,
        });
        running.catch(() => undefined);
        await vi.waitFor(() =>
          expect(run).toHaveBeenCalledWith(expect.anything(), text),
        );
        controller.abort(new Error('stop'));
        await expect(running).rejects.toThrow('stop');

        await expect(separate.query(sql`FROM t`)).resolves.toMatchObject({
          rows: [{ a: 1 }, { a: 2 }],
        });
        expect(cancel).not.toHaveBeenCalled();
        await separate.query(sql`ROLLBACK`);
        await expect(separate.query(sql`FROM t`)).resolves.toMatchObject({
          rows: [{ a: 1 }],
        });
      });

      it('waits for the end of a query that it fails to cancel', async () => {
        const separate = setup({
          instantiate: async () => db,
        }).duckdb.separateConnection();
        const cancel = vi
          .spyOn(db, 'cancelPendingQuery')
          .mockRejectedValue(new Error('no'));
        const { running, controller } = await begin(
          separate,
          sql`SELECT sum(sqrt(a.i * b.i)) AS s FROM range(20000) a(i), range(5000) b(i)`,
        );
        const next = separate.query(sql`SELECT 42 AS a`);
        controller.abort(new Error('stop'));
        await expect(running).rejects.toThrow('stop');
        await expect(next).resolves.toMatchObject({ rows: [{ a: 42 }] });
        expect(cancel).toHaveBeenCalledTimes(1);
      });

      it('goes on in a new worker when this one dies while it cancels', async () => {
        const failure = new AbortController();
        WORKER_FAILURES.set(db, failure.signal);
        const starts = [db, nodeDuckDB(blocking).db];
        const { duckdb } = setup({
          instantiate: async () => starts.shift() as AsyncDuckDB,
        });
        const separate = duckdb.separateConnection();
        const { running, controller } = await begin(separate);
        const waiting = separate.query(sql`SELECT 1 AS a`);

        await db.terminate();
        controller.abort(new Error('stop'));
        failure.abort(new Error('crash'));
        await expect(running).rejects.toThrow('stop');
        await expect(waiting).rejects.toThrow('crash');
        await expect(
          separate.query(sql`SELECT 42 AS a`),
        ).resolves.toMatchObject({ rows: [{ a: 42 }] });
      });
    });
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

  it('binds sql tag values as prepared-statement parameters and closes the statement', async () => {
    const { duckdb, calls } = setup();

    const rows = await duckdb.query(
      sql`SELECT x FROM range(10) t(x) WHERE x IN ${[2, 4, 6]} AND x > ${3} ORDER BY x`,
    );

    expect(rows).toEqual([{ x: 4 }, { x: 6 }]);
    expect(calls.prepared).toEqual([
      {
        text: 'SELECT x FROM range(10) t(x) WHERE x IN (?, ?, ?) AND x > ? ORDER BY x',
        params: [2, 4, 6, 3],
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

    expect(calls.prepared[0].params).toEqual([
      '2026-12-14T00:00:00.000Z',
      5,
      huge.toString(),
      null,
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
    WORKER_FAILURES.set(dead.db, worker.signal);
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
    WORKER_FAILURES.set(db, worker.signal);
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
});
