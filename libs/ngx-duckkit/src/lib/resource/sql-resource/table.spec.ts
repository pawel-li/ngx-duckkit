import { ApplicationRef, PLATFORM_ID, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { nodeDuckDB, startBlockingDuckDB } from '../../../testing/node-duckdb';
import { plainStandardSchema } from '../../../testing/schemas';
import { SqlRow } from '../../core/rows/types';
import { SqlRowValidationError } from '../../core/schema/errors';
import { SqlQuery } from '../../core/sql/types';
import { sql } from '../../core/sql/sql';
import { DuckDB, provideDuckDB } from '../../database/duckdb/duckdb';
import { SqlQueryError } from '../../database/duckdb/errors';
import { DuckDBTableFile, DuckDBTables } from '../../database/tables/types';
import { sqlResource } from './sql-resource';

interface Duck {
  id: number;
  name: string;
}

const TEAL = { id: 1, name: 'Teal' };
const MALLARD = { id: 2, name: 'Mallard' };
const PINTAIL = { id: 3, name: 'Pintail' };

const csv = (...ducks: Duck[]) =>
  ['id,name', ...ducks.map(({ id, name }) => `${id},${name}`), ''].join('\n');
const file = (text: string): DuckDBTableFile => ({
  data: new TextEncoder().encode(text),
  format: 'csv',
});

/** A promise to settle by hand. */
function gate() {
  let open: () => void = () => undefined;
  const opened = new Promise<void>((resolve) => (open = resolve));
  return { opened, open };
}

/** Waits until every resource has finished loading. */
const settle = () => TestBed.inject(ApplicationRef).whenStable();
const create = <T>(factory: () => T): T =>
  TestBed.runInInjectionContext(factory);

describe('table() in sqlResource()', () => {
  let blocking: Awaited<ReturnType<typeof startBlockingDuckDB>>;

  beforeAll(async () => {
    blocking = await startBlockingDuckDB();
    // The first CSV file is slow to read, which must not count for the first test.
    const { db } = nodeDuckDB(blocking);
    await db.registerFileBuffer('warm-up', file(csv(TEAL)).data);
    const connection = await db.connect();
    await connection.query(`FROM read_csv('warm-up')`);
    await connection.close();
    await db.dropFile('warm-up');
  }, 30_000);

  /**
   * Provides a database whose tables load from the CSV texts in `data`: change one, and
   * `refresh()` gets the new text. `loaders` are for the tests that decide when a file arrives.
   */
  function setup<K extends string>(
    initial: Record<K, string>,
    {
      loaders = {},
      platform = 'browser',
    }: { loaders?: DuckDBTables; platform?: string } = {},
  ) {
    const data: Record<K, string> = { ...initial };
    const { db, calls } = nodeDuckDB(blocking);
    const tables: DuckDBTables = {
      ...Object.fromEntries(
        (Object.keys(data) as K[]).map((name) => [
          name,
          async () => file(data[name]),
        ]),
      ),
      ...loaders,
    };
    TestBed.configureTestingModule({
      providers: [
        provideDuckDB({ instantiate: async () => db, tables }),
        { provide: PLATFORM_ID, useValue: platform },
      ],
    });
    const duckdb = TestBed.inject(DuckDB);
    const query = vi.spyOn(duckdb, 'query');
    return {
      duckdb,
      data,
      calls,
      /** How many queries the resources have started. */
      runs: () => query.mock.calls.length,
      /** Makes the next query of a resource wait, before DuckDB gets it. */
      holdNextQuery: () => {
        const { opened, open } = gate();
        const run = DuckDB.prototype.query.bind(duckdb);
        query.mockImplementationOnce(async (input, options) => {
          await opened;
          return run(input, options);
        });
        return open;
      },
    };
  }

  /** The usual resource: every duck, from the table that it follows. */
  const allDucks = () =>
    create(() =>
      sqlResource<Duck>(
        ({ sql, table }) => sql`SELECT * FROM ${table('ducks')} ORDER BY id`,
      ),
    );

  describe('following a table', () => {
    it('shows the new rows after a refresh', async () => {
      const { duckdb, data, runs } = setup({ ducks: csv(TEAL) });
      const ducks = allDucks();
      await settle();
      expect(ducks.value()).toEqual([TEAL]);

      data.ducks = csv(TEAL, MALLARD);
      await duckdb.refresh('ducks');
      await settle();

      expect(ducks.status()).toBe('resolved');
      expect(ducks.value()).toEqual([TEAL, MALLARD]);
      expect(runs()).toBe(2);
    });

    it('does not show new rows for a plain table name until reload()', async () => {
      const { duckdb, data, runs } = setup({ ducks: csv(TEAL) });
      const fromFunction = create(() =>
        sqlResource<Duck>(({ sql }) => sql`SELECT * FROM ducks`),
      );
      const fixed = create(() => sqlResource<Duck>(sql`SELECT * FROM ducks`));
      await settle();

      data.ducks = csv(MALLARD);
      await duckdb.refresh('ducks');
      await settle();
      expect(fromFunction.value()).toEqual([TEAL]);
      expect(fixed.value()).toEqual([TEAL]);
      expect(runs()).toBe(2);

      fromFunction.reload();
      fixed.reload();
      await settle();
      expect(fromFunction.value()).toEqual([MALLARD]);
      expect(fixed.value()).toEqual([MALLARD]);
    });

    it('does not run again when another table is refreshed', async () => {
      const { duckdb, data, runs } = setup({
        ducks: csv(TEAL),
        geese: csv(MALLARD),
      });
      const ducks = allDucks();
      await settle();
      const before = ducks.value();

      data.geese = csv(PINTAIL);
      await duckdb.refresh('geese');
      await settle();

      expect(runs()).toBe(1);
      expect(ducks.value()).toBe(before);
    });

    it('follows both tables of a join', async () => {
      const { duckdb, data, runs } = setup({
        ducks: csv(TEAL),
        ponds: 'duck,pond\n1,North\n',
      });
      const places = create(() =>
        sqlResource(
          ({ sql, table }) =>
            sql`SELECT name, pond FROM ${table('ducks')} d JOIN ${table('ponds')} p ON p.duck = d.id`,
        ),
      );
      await settle();
      expect(places.value()).toEqual([{ name: 'Teal', pond: 'North' }]);

      data.ponds = 'duck,pond\n1,South\n';
      await duckdb.refresh('ponds');
      await settle();
      expect(places.value()).toEqual([{ name: 'Teal', pond: 'South' }]);

      data.ducks = csv({ id: 1, name: 'Garganey' });
      await duckdb.refresh('ducks');
      await settle();
      expect(places.value()).toEqual([{ name: 'Garganey', pond: 'South' }]);
      expect(runs()).toBe(3);
    });

    it('runs once when both tables of a join were refreshed', async () => {
      const { duckdb, data, runs } = setup({
        ducks: csv(TEAL),
        geese: csv(MALLARD),
      });
      const pairs = create(() =>
        sqlResource(
          ({ sql, table }) =>
            sql`SELECT d.name AS duck, g.name AS goose FROM ${table('ducks')} d, ${table('geese')} g`,
        ),
      );
      await settle();

      data.ducks = csv(PINTAIL);
      data.geese = csv(TEAL);
      await Promise.all([duckdb.refresh('ducks'), duckdb.refresh('geese')]);
      await settle();

      expect(pairs.value()).toEqual([{ duck: 'Pintail', goose: 'Teal' }]);
      expect(runs()).toBe(2);
    });

    it('runs once per refresh when it names the same table twice', async () => {
      const { duckdb, data, runs } = setup({ ducks: csv(TEAL) });
      const pairs = create(() =>
        sqlResource(
          ({ sql, table }) =>
            sql`SELECT a.name AS a, b.name AS b FROM ${table('ducks')} a JOIN ${table('ducks')} b USING (id)`,
        ),
      );
      await settle();

      for (const duck of [MALLARD, PINTAIL]) {
        const before = runs();
        data.ducks = csv(duck);
        await duckdb.refresh('ducks');
        await settle();
        expect(pairs.value()).toEqual([{ a: duck.name, b: duck.name }]);
        expect(runs()).toBe(before + 1);
      }
    });

    it('runs again, with equal rows, when the data did not change', async () => {
      const { duckdb, runs } = setup({ ducks: csv(TEAL) });
      const ducks = allDucks();
      await settle();

      await duckdb.refresh('ducks');
      await settle();

      expect(runs()).toBe(2);
      expect(ducks.status()).toBe('resolved');
      expect(ducks.value()).toEqual([TEAL]);
    });

    it('updates every resource on the table, and only those', async () => {
      const { duckdb, data, runs } = setup({
        ducks: csv(TEAL),
        geese: csv(PINTAIL),
      });
      const ducks = allDucks();
      const count = create(() =>
        sqlResource(
          ({ sql, table }) => sql`SELECT count(*) AS n FROM ${table('ducks')}`,
        ),
      );
      const geese = create(() =>
        sqlResource<Duck>(
          ({ sql, table }) => sql`SELECT * FROM ${table('geese')}`,
        ),
      );
      await settle();
      expect(runs()).toBe(3);

      data.ducks = csv(TEAL, MALLARD);
      await duckdb.refresh('ducks');
      await settle();

      expect(ducks.value()).toEqual([TEAL, MALLARD]);
      expect(count.value()).toEqual([{ n: 2 }]);
      expect(geese.value()).toEqual([PINTAIL]);
      expect(runs()).toBe(5);
    });

    it('starts with the new rows when created after a refresh, and runs once', async () => {
      const { duckdb, data, runs } = setup({ ducks: csv(TEAL) });
      await duckdb.database();
      data.ducks = csv(MALLARD);
      await duckdb.refresh('ducks');

      const ducks = allDucks();
      await settle();

      expect(ducks.value()).toEqual([MALLARD]);
      expect(runs()).toBe(1);
    });
  });

  describe('names', () => {
    it('gives the quoted name, which can only be a name', async () => {
      const name = 'my "ducks"; DROP TABLE x';
      const { duckdb, data } = setup({ [name]: csv(TEAL) });
      let given: SqlQuery | undefined;
      const ducks = create(() =>
        sqlResource<Duck>(({ sql, table }) => {
          given = table(name);
          return sql`SELECT * FROM ${given}`;
        }),
      );
      await settle();
      expect(given).toMatchObject({
        text: '"my ""ducks""; DROP TABLE x"',
        params: [],
      });
      expect(ducks.value()).toEqual([TEAL]);

      data[name] = csv(MALLARD);
      await duckdb.refresh(name);
      await settle();
      expect(ducks.value()).toEqual([MALLARD]);
    });

    it('follows a table named in another case, as DuckDB finds it', async () => {
      const { duckdb, data, runs } = setup({ Ducks: csv(TEAL) });
      const ducks = ['ducks', 'DUCKS', 'Ducks'].map((name) =>
        create(() =>
          sqlResource<Duck>(
            ({ sql, table }) => sql`SELECT * FROM ${table(name)}`,
          ),
        ),
      );
      await settle();
      expect(ducks.map((it) => it.value())).toEqual([[TEAL], [TEAL], [TEAL]]);

      data.Ducks = csv(MALLARD);
      await duckdb.refresh('Ducks');
      await settle();

      expect(ducks.map((it) => it.value())).toEqual([
        [MALLARD],
        [MALLARD],
        [MALLARD],
      ]);
      expect(runs()).toBe(6);
    });

    it('follows the table that a signal names, and no longer the one before', async () => {
      const { duckdb, data, runs } = setup({
        ducks: csv(TEAL),
        geese: csv(MALLARD),
      });
      const name = signal('ducks');
      const birds = create(() =>
        sqlResource<Duck>(
          ({ sql, table }) => sql`SELECT * FROM ${table(name())}`,
        ),
      );
      await settle();
      name.set('geese');
      await settle();
      expect(birds.value()).toEqual([MALLARD]);

      await duckdb.refresh('ducks');
      await settle();
      expect(runs()).toBe(2);

      data.geese = csv(PINTAIL);
      await duckdb.refresh('geese');
      await settle();
      expect(birds.value()).toEqual([PINTAIL]);
      expect(runs()).toBe(3);
    });
  });

  describe('the query function', () => {
    it('follows a table named in one branch only while that branch is taken', async () => {
      const { duckdb, data, runs } = setup({
        ducks: csv(TEAL),
        geese: csv(MALLARD),
      });
      const withGeese = signal(false);
      const birds = create(() =>
        sqlResource<Duck>(({ sql, table }) =>
          withGeese()
            ? sql`SELECT * FROM ${table('ducks')} UNION ALL FROM ${table('geese')} ORDER BY id`
            : sql`SELECT * FROM ${table('ducks')}`,
        ),
      );
      await settle();
      await duckdb.refresh('geese');
      await settle();
      expect(runs()).toBe(1);

      withGeese.set(true);
      await settle();
      expect(runs()).toBe(2);
      data.geese = csv(PINTAIL);
      await duckdb.refresh('geese');
      await settle();
      expect(birds.value()).toEqual([TEAL, PINTAIL]);
      expect(runs()).toBe(3);

      withGeese.set(false);
      await settle();
      expect(runs()).toBe(4);
      await duckdb.refresh('geese');
      await settle();
      expect(birds.value()).toEqual([TEAL]);
      expect(runs()).toBe(4);
    });

    it('stays idle through a refresh while it returns undefined, and catches up later', async () => {
      const { duckdb, data, runs } = setup({ ducks: csv(TEAL) });
      const shown = signal(false);
      const ducks = create(() =>
        sqlResource<Duck>(({ sql, table }) => {
          // Named also while there is nothing to run, so the refresh reaches the resource.
          const name = table('ducks');
          return shown() ? sql`SELECT * FROM ${name}` : undefined;
        }),
      );
      await settle();
      expect(ducks.status()).toBe('idle');

      data.ducks = csv(MALLARD);
      await duckdb.refresh('ducks');
      await settle();
      expect(ducks.status()).toBe('idle');
      expect(ducks.value()).toBeUndefined();
      expect(runs()).toBe(0);

      shown.set(true);
      await settle();
      expect(ducks.value()).toEqual([MALLARD]);
      expect(runs()).toBe(1);
    });

    it('shows the new rows when it was idle only while the table was refreshed', async () => {
      const { duckdb, data } = setup({ ducks: csv(TEAL) });
      const shown = signal(true);
      const ducks = create(() =>
        sqlResource<Duck>(({ sql, table }) =>
          shown() ? sql`SELECT * FROM ${table('ducks')}` : undefined,
        ),
      );
      await settle();
      expect(ducks.value()).toEqual([TEAL]);

      shown.set(false);
      await settle();
      data.ducks = csv(MALLARD);
      await duckdb.refresh('ducks');
      await settle();
      expect(ducks.status()).toBe('idle');

      shown.set(true);
      await settle();
      expect(ducks.value()).toEqual([MALLARD]);
    });

    it('runs again although it returns the same SqlQuery object each time', async () => {
      const { duckdb, data, runs } = setup({ ducks: csv(TEAL) });
      const same = sql`SELECT * FROM ducks`;
      const ducks = create(() =>
        sqlResource<Duck>(({ table }) => {
          table('ducks');
          return same;
        }),
      );
      await settle();
      expect(ducks.value()).toEqual([TEAL]);

      // Twice, as the second time the query is compared with the copy made the first time.
      for (const duck of [MALLARD, PINTAIL]) {
        data.ducks = csv(duck);
        await duckdb.refresh('ducks');
        await settle();
        expect(ducks.value()).toEqual([duck]);
      }
      expect(runs()).toBe(3);
    });

    it('catches up with a refresh that happened while it threw', async () => {
      const { duckdb, data } = setup({ ducks: csv(TEAL) });
      const broken = signal(false);
      const ducks = create(() =>
        sqlResource<Duck>(({ sql, table }) => {
          const name = table('ducks');
          if (broken()) throw new Error('not now');
          return sql`SELECT * FROM ${name}`;
        }),
      );
      await settle();

      broken.set(true);
      await settle();
      expect(ducks.status()).toBe('error');
      data.ducks = csv(MALLARD);
      await duckdb.refresh('ducks');
      await settle();
      expect(ducks.error()?.message).toBe('not now');

      broken.set(false);
      await settle();
      expect(ducks.value()).toEqual([MALLARD]);
    });

    it('keeps the values of signals bound as parameters', async () => {
      const { duckdb, data, calls } = setup({ ducks: csv(TEAL, MALLARD) });
      const name = signal('Teal');
      const ducks = create(() =>
        sqlResource<Duck>(
          ({ sql, table }) =>
            sql`SELECT * FROM ${table('ducks')} WHERE name = ${name()}`,
        ),
      );
      await settle();

      data.ducks = csv({ id: 9, name: 'Teal' }, MALLARD);
      await duckdb.refresh('ducks');
      await settle();
      expect(ducks.value()).toEqual([{ id: 9, name: 'Teal' }]);

      name.set("Mallard' OR true --");
      await settle();
      expect(ducks.value()).toEqual([]);

      const text = 'SELECT * FROM "ducks" WHERE name = ?';
      expect(calls.prepared).toEqual([
        { text, params: ['Teal'] },
        { text, params: ['Teal'] },
        { text, params: ["Mallard' OR true --"] },
      ]);
    });

    it('runs once for a signal change and a refresh together', async () => {
      const { duckdb, data, runs } = setup({ ducks: csv(TEAL, MALLARD) });
      const id = signal(TEAL.id);
      const ducks = create(() =>
        sqlResource<Duck>(
          ({ sql, table }) =>
            sql`SELECT * FROM ${table('ducks')} WHERE id = ${id()}`,
        ),
      );
      await settle();

      data.ducks = csv(TEAL, { id: MALLARD.id, name: 'Garganey' });
      await duckdb.refresh('ducks');
      // Before Angular runs its effects, so the resource sees both changes at once.
      id.set(MALLARD.id);
      await settle();
      expect(ducks.value()).toEqual([{ id: MALLARD.id, name: 'Garganey' }]);
      expect(runs()).toBe(2);

      // Neither change was put off to the next time.
      TestBed.tick();
      await settle();
      expect(runs()).toBe(2);
    });
  });

  describe('timing', () => {
    it('ends with the newest rows after many refreshes in a row', async () => {
      const { duckdb, data } = setup({ ducks: csv(TEAL) });
      const ducks = allDucks();
      await settle();

      for (let id = 10; id < 20; id++) {
        data.ducks = csv({ id, name: `Duck ${id}` });
        await duckdb.refresh('ducks');
      }
      await settle();

      expect(ducks.value()).toEqual([{ id: 19, name: 'Duck 19' }]);
    });

    it('ends with the rows of the last refresh when the files arrive in reverse', async () => {
      const arrivals: ((text: string) => void)[] = [];
      let started = false;
      const { duckdb, runs } = setup(
        {},
        {
          loaders: {
            ducks: async () =>
              file(
                started
                  ? await new Promise<string>((resolve) =>
                      arrivals.push(resolve),
                    )
                  : csv(TEAL),
              ),
          },
        },
      );
      const ducks = allDucks();
      await settle();
      started = true;

      const older = duckdb.refresh('ducks');
      const newer = duckdb.refresh('ducks');
      await vi.waitFor(() => expect(arrivals).toHaveLength(2));
      arrivals[1](csv(PINTAIL));
      await newer;
      await settle();
      expect(ducks.value()).toEqual([PINTAIL]);

      arrivals[0](csv(MALLARD));
      await older;
      await settle();
      expect(ducks.value()).toEqual([PINTAIL]);
      expect(runs()).toBe(2);
    });

    it('holds the old rows, without a run, until the file has arrived', async () => {
      const { opened, open } = gate();
      const load = vi
        .fn(async () => file(csv(TEAL)))
        .mockImplementationOnce(async () => file(csv(TEAL)))
        .mockImplementationOnce(async () => {
          await opened;
          return file(csv(MALLARD));
        });
      const { duckdb, runs } = setup({}, { loaders: { ducks: load } });
      const ducks = allDucks();
      await settle();

      const refreshed = duckdb.refresh('ducks');
      await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(2));
      await settle();
      expect(ducks.status()).toBe('resolved');
      expect(ducks.value()).toEqual([TEAL]);
      expect(runs()).toBe(1);

      open();
      await refreshed;
      await settle();
      expect(ducks.value()).toEqual([MALLARD]);
      expect(runs()).toBe(2);
    });

    it('ends with the new rows when the first load was still waiting', async () => {
      const { duckdb, data, runs, holdNextQuery } = setup({
        ducks: csv(TEAL),
      });
      const release = holdNextQuery();
      const ducks = allDucks();
      TestBed.tick();
      expect(runs()).toBe(1);

      data.ducks = csv(MALLARD);
      await duckdb.refresh('ducks');
      expect(ducks.status()).toBe('loading');
      release();
      await settle();

      expect(ducks.value()).toEqual([MALLARD]);
      expect(runs()).toBe(2);
    });

    it('drops the old rows when DuckDB had read them before the refresh', async () => {
      const { duckdb, data } = setup({ ducks: csv(TEAL) });
      const connection = await duckdb.connection();
      const read = gate();
      const answer = gate();
      const run = connection.query.bind(connection);
      let held = false;
      const spy = vi.spyOn(connection, 'query');
      spy.mockImplementation((async (text: string) => {
        const result = await run(text);
        if (!held && text.startsWith('SELECT')) {
          held = true;
          read.open();
          await answer.opened;
        }
        return result;
      }) as typeof connection.query);

      const ducks = allDucks();
      TestBed.tick();
      await read.opened;

      // It waits for the query that DuckDB is still running.
      data.ducks = csv(MALLARD);
      const refreshed = duckdb.refresh('ducks');
      answer.open();
      await refreshed;
      await settle();

      expect(ducks.value()).toEqual([MALLARD]);
    });

    it('aborts the run of an earlier refresh when the next one comes', async () => {
      const { duckdb, data, holdNextQuery } = setup({ ducks: csv(TEAL) });
      const ducks = allDucks();
      await settle();

      const release = holdNextQuery();
      data.ducks = csv(MALLARD);
      await duckdb.refresh('ducks');
      TestBed.tick();
      const signalOf = (call: number) =>
        vi.mocked(duckdb.query).mock.calls[call][1]?.signal;
      expect(signalOf(1)?.aborted).toBe(false);

      data.ducks = csv(PINTAIL);
      await duckdb.refresh('ducks');
      TestBed.tick();
      expect(signalOf(1)?.aborted).toBe(true);

      release();
      await settle();
      expect(ducks.value()).toEqual([PINTAIL]);
    });
  });

  describe('a refresh that fails', () => {
    it('does not run the resource again, nor change its value', async () => {
      const load = vi
        .fn(async () => file(csv(MALLARD)))
        .mockImplementationOnce(async () => file(csv(TEAL)))
        // Not UTF-8, so DuckDB cannot read it.
        .mockImplementationOnce(async () => ({
          data: new Uint8Array([0x61, 0x0a, 0xff, 0xfe, 0x0a]),
          format: 'csv',
        }));
      const { duckdb, runs } = setup({}, { loaders: { ducks: load } });
      const ducks = allDucks();
      await settle();
      const before = ducks.value();

      await expect(duckdb.refresh('ducks')).rejects.toMatchObject({
        code: 'refresh-failed',
        cause: expect.any(SqlQueryError),
      });
      await settle();
      expect(runs()).toBe(1);
      expect(ducks.status()).toBe('resolved');
      expect(ducks.value()).toBe(before);

      // The table itself has its rows too, and the next refresh is followed.
      ducks.reload();
      await settle();
      expect(ducks.value()).toEqual([TEAL]);
      await duckdb.refresh('ducks');
      await settle();
      expect(ducks.value()).toEqual([MALLARD]);
    });

    it('does not run the resource again when the file does not arrive', async () => {
      const load = vi
        .fn(async () => file(csv(TEAL)))
        .mockImplementationOnce(async () => file(csv(TEAL)))
        .mockRejectedValueOnce(new Error('offline'));
      const { duckdb, runs } = setup({}, { loaders: { ducks: load } });
      const ducks = allDucks();
      await settle();

      await expect(duckdb.refresh('ducks')).rejects.toMatchObject({
        code: 'refresh-failed',
        cause: new Error('offline'),
      });
      await settle();

      expect(runs()).toBe(1);
      expect(ducks.value()).toEqual([TEAL]);
    });

    it('does not run a resource whose table is not in `tables`', async () => {
      const { duckdb, runs } = setup({ ducks: csv(TEAL) });
      const connection = await duckdb.connection();
      await connection.query('CREATE OR REPLACE TABLE swans AS SELECT 1 AS a');
      const swans = create(() =>
        sqlResource(({ sql, table }) => sql`SELECT * FROM ${table('swans')}`),
      );
      await settle();
      expect(swans.value()).toEqual([{ a: 1 }]);

      await expect(duckdb.refresh('swans')).rejects.toMatchObject({
        code: 'unknown-table',
      });
      await settle();
      expect(runs()).toBe(1);
    });
  });

  describe('the value during the run', () => {
    it('gives the default value without keepPrevious', async () => {
      const { duckdb, data, holdNextQuery } = setup({ ducks: csv(TEAL) });
      const ducks = create(() =>
        sqlResource<Duck>(
          ({ sql, table }) => sql`SELECT * FROM ${table('ducks')}`,
          { defaultValue: [] },
        ),
      );
      await settle();
      expect(ducks.value()).toEqual([TEAL]);

      const release = holdNextQuery();
      data.ducks = csv(MALLARD);
      await duckdb.refresh('ducks');
      TestBed.tick();
      expect(ducks.status()).toBe('loading');
      expect(ducks.value()).toEqual([]);

      release();
      await settle();
      expect(ducks.value()).toEqual([MALLARD]);
    });

    it('holds the old rows with keepPrevious', async () => {
      const { duckdb, data, runs, holdNextQuery } = setup({
        ducks: csv(TEAL),
      });
      const ducks = create(() =>
        sqlResource<Duck>(
          ({ sql, table }) => sql`SELECT * FROM ${table('ducks')}`,
          { defaultValue: [], keepPrevious: true },
        ),
      );
      await settle();

      const release = holdNextQuery();
      data.ducks = csv(MALLARD);
      await duckdb.refresh('ducks');
      TestBed.tick();
      expect(ducks.isLoading()).toBe(true);
      expect(ducks.value()).toEqual([TEAL]);

      release();
      await settle();
      expect(ducks.status()).toBe('resolved');
      expect(ducks.value()).toEqual([MALLARD]);
      expect(runs()).toBe(2);
    });

    it('keeps the same array when `equal` finds the new rows equal', async () => {
      const { duckdb, data, runs } = setup({ ducks: csv(TEAL) });
      const equal = vi.fn(
        (a: Duck[], b: Duck[]) => JSON.stringify(a) === JSON.stringify(b),
      );
      const ducks = create(() =>
        sqlResource<Duck>(
          ({ sql, table }) => sql`SELECT * FROM ${table('ducks')}`,
          { equal, keepPrevious: true },
        ),
      );
      await settle();
      const before = ducks.value();

      await duckdb.refresh('ducks');
      await settle();
      expect(runs()).toBe(2);
      expect(ducks.value()).toBe(before);
      expect(equal).toHaveBeenCalled();

      data.ducks = csv(MALLARD);
      await duckdb.refresh('ducks');
      await settle();
      expect(ducks.value()).toEqual([MALLARD]);
      for (const [a, b] of equal.mock.calls) {
        expect(Array.isArray(a) && Array.isArray(b)).toBe(true);
      }
    });

    it.each([false, true])(
      'replaces rows from set() at the next refresh, with keepPrevious: %s',
      async (keepPrevious) => {
        const { duckdb, data, runs } = setup({ ducks: csv(TEAL) });
        const ducks = create(() =>
          sqlResource<Duck>(
            ({ sql, table }) => sql`SELECT * FROM ${table('ducks')}`,
            { keepPrevious },
          ),
        );
        await settle();

        ducks.set([PINTAIL]);
        await settle();
        expect(ducks.status()).toBe('local');
        expect(ducks.value()).toEqual([PINTAIL]);
        expect(runs()).toBe(1);

        data.ducks = csv(MALLARD);
        await duckdb.refresh('ducks');
        await settle();
        expect(ducks.status()).toBe('resolved');
        expect(ducks.value()).toEqual([MALLARD]);
      },
    );
  });

  describe('rows with a parser', () => {
    it('maps the new rows with a function, and takes its type', async () => {
      const { duckdb, data } = setup({ ducks: csv(TEAL) });
      const names = create(() =>
        sqlResource(
          ({ sql, table }) => sql`SELECT name FROM ${table('ducks')}`,
          (row: SqlRow) => String(row['name']),
          { defaultValue: [] },
        ),
      );
      expectTypeOf(names.value()).toEqualTypeOf<string[]>();
      await settle();
      expect(names.value()).toEqual(['Teal']);

      data.ducks = csv(MALLARD);
      await duckdb.refresh('ducks');
      await settle();
      expect(names.value()).toEqual(['Mallard']);
    });

    it('checks the new rows with a schema', async () => {
      const { duckdb, data } = setup({ ducks: csv(TEAL) });
      const schema = plainStandardSchema<{ label: string }>((value) => {
        const { name } = value as Duck;
        return typeof name === 'string'
          ? { value: { label: `Duck: ${name}` } }
          : { issues: [{ message: 'Expected a string' }] };
      });
      const ducks = create(() =>
        sqlResource(
          ({ sql, table }) => sql`SELECT * FROM ${table('ducks')}`,
          schema,
        ),
      );
      expectTypeOf(ducks.value()).toEqualTypeOf<
        { label: string }[] | undefined
      >();
      await settle();
      expect(ducks.value()).toEqual([{ label: 'Duck: Teal' }]);

      // Now the names are numbers.
      data.ducks = 'id,name\n1,7\n';
      await duckdb.refresh('ducks');
      await settle();
      expect(ducks.error()).toBeInstanceOf(SqlRowValidationError);

      data.ducks = csv(MALLARD);
      await duckdb.refresh('ducks');
      await settle();
      expect(ducks.error()).toBeUndefined();
      expect(ducks.value()).toEqual([{ label: 'Duck: Mallard' }]);
    });

    it('gives rows of the type that is named', async () => {
      setup({ ducks: csv(TEAL) });
      const ducks = allDucks();
      expectTypeOf(ducks.value()).toEqualTypeOf<Duck[] | undefined>();
      await settle();
      expect(ducks.value()?.[0].name).toBe('Teal');
    });
  });

  describe('errors, destroy and the server', () => {
    it('recovers from an error when a refresh brings the missing column', async () => {
      const { duckdb, data } = setup({ ducks: 'id\n1\n' });
      const names = create(() =>
        sqlResource(
          ({ sql, table }) => sql`SELECT name FROM ${table('ducks')}`,
        ),
      );
      await settle();
      expect(names.status()).toBe('error');
      expect(names.error()).toBeInstanceOf(SqlQueryError);

      data.ducks = csv(TEAL);
      await duckdb.refresh('ducks');
      await settle();
      expect(names.status()).toBe('resolved');
      expect(names.error()).toBeUndefined();
      expect(names.value()).toEqual([{ name: 'Teal' }]);
    });

    it('goes into the error state when a refresh takes a column away', async () => {
      const { duckdb, data } = setup({ ducks: csv(TEAL) });
      const names = create(() =>
        sqlResource(
          ({ sql, table }) => sql`SELECT name FROM ${table('ducks')}`,
        ),
      );
      await settle();
      expect(names.status()).toBe('resolved');

      data.ducks = 'id\n1\n';
      await duckdb.refresh('ducks');
      await settle();
      expect(names.status()).toBe('error');
      expect(names.error()).toMatchObject({ code: 'query-failed' });
    });

    it('runs nothing once destroyed', async () => {
      const { duckdb, data, runs } = setup({ ducks: csv(TEAL) });
      const query = vi.fn();
      const ducks = create(() =>
        sqlResource<Duck>(({ sql, table }) => {
          query();
          return sql`SELECT * FROM ${table('ducks')}`;
        }),
      );
      await settle();
      ducks.destroy();
      expect(ducks.status()).toBe('idle');
      expect(ducks.value()).toBeUndefined();
      const asked = query.mock.calls.length;

      data.ducks = csv(MALLARD);
      await duckdb.refresh('ducks');
      TestBed.tick();
      await settle();

      expect(runs()).toBe(1);
      expect(query).toHaveBeenCalledTimes(asked);
      // Not status(): reading it after a destroyed resource's params changed gives `loading`,
      // for Angular's own resource() too.
    });

    it('stays idle on the server, also after a refresh', async () => {
      const { duckdb, runs, calls } = setup(
        { ducks: csv(TEAL) },
        { platform: 'server' },
      );
      const query = vi.fn();
      const ducks = create(() =>
        sqlResource<Duck>(
          ({ sql, table }) => {
            query();
            return sql`SELECT * FROM ${table('ducks')}`;
          },
          { defaultValue: [] },
        ),
      );
      await settle();
      expect(ducks.status()).toBe('idle');
      expect(calls.connects).toBe(0);

      // This database has an engine to start, unlike a real server.
      await duckdb.refresh('ducks');
      await settle();
      expect(ducks.status()).toBe('idle');
      expect(ducks.value()).toEqual([]);
      expect(query).not.toHaveBeenCalled();
      expect(runs()).toBe(0);
    });
  });
});
