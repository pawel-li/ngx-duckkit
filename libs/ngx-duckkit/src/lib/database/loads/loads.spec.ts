import {
  EnvironmentInjector,
  ErrorHandler,
  createEnvironmentInjector,
} from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { AsyncDuckDBConnection } from '@duckdb/duckdb-wasm';
import { KeptDuckDB, keepDuckDB } from '../../../testing/node-duckdb';
import { toSqlQuery } from '../../core/sql/sql';
import { DuckDB, provideDuckDB } from '../duckdb/duckdb';
import { DuckDBOptions } from '../duckdb/types';
import { DuckDBTableFile } from '../files/types';
import { incremental } from '../incremental/incremental';
import { IncrementalOptions } from '../incremental/types';
import { selfHostedBundles } from '../instantiate/instantiate';
import { DuckDBTables } from '../tables/types';

// Each test waits for DuckDB, which takes seconds on a busy machine.
vi.setConfig({ testTimeout: 60_000 });

const csv = (...lines: string[]): DuckDBTableFile => ({
  data: new TextEncoder().encode(`${lines.join('\n')}\n`),
  format: 'csv',
});
const NOON = Date.UTC(2026, 11, 23, 12);
const MINUTE = 60_000;

describe('tables that storage keeps', () => {
  let kept: KeptDuckDB;
  beforeAll(() => {
    kept = keepDuckDB();
  });
  afterAll(() => kept.end());

  let online: boolean;
  let open: Set<EnvironmentInjector>;

  beforeEach(async () => {
    await kept.reset();
    open = new Set();
    online = true;
    vi.stubGlobal('Worker', kept.Worker);
    vi.spyOn(navigator, 'onLine', 'get').mockImplementation(() => online);
    // Only the date: DuckDB and the thread that it runs in need real timers.
    vi.useFakeTimers({ toFake: ['Date'], now: NOON });
  });

  afterEach(() => {
    for (const page of open) page.destroy();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  /** Opens the app on the database that the last visit left. */
  function visit(tables: DuckDBTables, options: DuckDBOptions = {}) {
    const errors: unknown[] = [];
    const page = createEnvironmentInjector(
      [
        provideDuckDB({
          bundles: selfHostedBundles(),
          storage: { open: async () => undefined },
          tables,
          ...options,
        }),
        {
          provide: ErrorHandler,
          useValue: { handleError: (error: unknown) => errors.push(error) },
        },
      ],
      TestBed.inject(EnvironmentInjector),
    );
    open.add(page);
    const duckdb = page.get(DuckDB);
    const query = (text: string) => duckdb.query(toSqlQuery(text));
    return {
      duckdb,
      query,
      rows: (table = 'orders') => query(`FROM ${table} ORDER BY ALL`),
      /** What went to Angular's `ErrorHandler`. */
      errors,
      close: () => {
        open.delete(page);
        page.destroy();
      },
    };
  }

  /** Waits until a refresh in the background has changed the table. */
  const refreshed = (duckdb: DuckDB, times = 1, table = 'orders') =>
    vi.waitFor(() => expect(duckdb.tableVersion(table)).toBe(times), 20_000);

  /** A table whose source gives the next of `files` each time, or fails with it. */
  function source(
    ...files: (DuckDBTableFile | Promise<DuckDBTableFile> | Error)[]
  ) {
    return vi.fn(async () => {
      const file = files.shift() ?? new Error('No more files.');
      if (file instanceof Error) throw file;
      return file;
    });
  }

  /** Changes to a table, each time the next of `files`, and the versions that they were asked from. */
  function changing(...files: DuckDBTableFile[]) {
    const asked: string[] = [];
    const options: IncrementalOptions = {
      key: 'id',
      version: 'version',
      changes: (since) => {
        asked.push(since);
        return source(...files.splice(0, 1));
      },
    };
    return { asked, options };
  }

  it('get only what changed since the last visit', async () => {
    const load = source(csv('id,version', '1,1', '2,2'));
    const { asked, options } = changing(
      csv('id,version', '2,3'),
      csv('id,version', '3,4'),
      csv('id,version', '4,5'),
    );
    const tables = {
      orders: { source: load, incremental: incremental(options) },
    };

    const first = visit(tables);
    await first.rows();
    await first.duckdb.refresh('orders');
    first.close();

    const second = visit(tables);
    await expect(second.rows()).resolves.toEqual([
      { id: 1, version: 1 },
      { id: 2, version: 3 },
    ]);
    await second.duckdb.refresh('orders');
    second.close();

    const third = visit(tables);
    await third.duckdb.refresh('orders');
    await expect(third.rows()).resolves.toEqual([
      { id: 1, version: 1 },
      { id: 2, version: 3 },
      { id: 3, version: 4 },
      { id: 4, version: 5 },
    ]);
    expect(asked).toEqual(['2', '3', '4']);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('load as a whole when another column has the version now', async () => {
    const load = source(
      csv('id,version,changed', '1,900,5'),
      csv('id,version,changed', '1,901,6'),
    );
    const { asked, options } = changing(csv('id,version,changed', '1,902,7'));
    const first = visit({
      orders: { source: load, incremental: incremental(options) },
    });
    await first.rows();
    first.close();

    const { duckdb, rows } = visit({
      orders: {
        source: load,
        incremental: incremental({ ...options, version: 'changed' }),
      },
    });
    await duckdb.refresh('orders');
    expect(asked).toEqual([]);
    expect(load).toHaveBeenCalledTimes(2);

    await duckdb.refresh('orders');
    expect(asked).toEqual(['6']);
    await expect(rows()).resolves.toEqual([
      { id: 1, version: 902, changed: 7 },
    ]);
  });

  it('load as a whole when the last visit ended in the middle of that', async () => {
    // The server has started over, so the version from before is of no use.
    const load = source(
      csv('id,version', '1,900'),
      csv('id,version', '1,1'),
      csv('id,version', '1,2'),
    );
    const { asked, options } = changing();
    const tables = {
      orders: { source: load, incremental: incremental(options) },
    };
    const first = visit(tables);
    await first.rows();

    const { query } = AsyncDuckDBConnection.prototype;
    const created = new Promise<void>((resolve) => {
      vi.spyOn(AsyncDuckDBConnection.prototype, 'query').mockImplementation(
        async function (this: AsyncDuckDBConnection, text) {
          const result = await query.call(this, text);
          if (text.startsWith('CREATE OR REPLACE TABLE')) {
            first.close();
            resolve();
          }
          return result;
        },
      );
    });
    first.duckdb.refresh('orders', { full: true }).catch(() => undefined);
    await created;
    vi.mocked(AsyncDuckDBConnection.prototype.query).mockRestore();

    const second = visit(tables);
    await expect(second.rows()).resolves.toEqual([{ id: 1, version: 1 }]);
    await second.duckdb.refresh('orders');
    await expect(second.rows()).resolves.toEqual([{ id: 1, version: 2 }]);
    expect(asked).toEqual([]);
    expect(load).toHaveBeenCalledTimes(3);
  });

  it('keeps the saved version when a full refresh fails before replacing the table', async () => {
    const load = source(
      csv('id,version', '1,10'),
      // Missing required version column: incremental.create() fails before CREATE OR REPLACE.
      csv('id,other', '1,99'),
    );
    const { asked, options } = changing(csv('id,version', '2,11'));
    const tables = {
      orders: { source: load, incremental: incremental(options) },
    };
    const page = visit(tables);
    await page.rows();

    await expect(
      page.duckdb.refresh('orders', { full: true }),
    ).rejects.toMatchObject({ code: 'refresh-failed' });
    await expect(page.rows()).resolves.toEqual([{ id: 1, version: 10 }]);

    await page.duckdb.refresh('orders');
    expect(asked).toEqual(['10']);
    await expect(page.rows()).resolves.toEqual([
      { id: 1, version: 10 },
      { id: 2, version: 11 },
    ]);
  });

  it('keep what the library notes where they are, also after a USE', async () => {
    const { asked, options } = changing(
      csv('id,version', '1,2'),
      csv('id,version', '1,3'),
    );
    const tables = {
      orders: {
        source: source(csv('id,version', '1,1')),
        incremental: incremental(options),
      },
    };
    const init: DuckDBOptions['init'] = async ({ connection }) => {
      await connection.query('CREATE SCHEMA IF NOT EXISTS elsewhere');
      await connection.query('USE elsewhere');
    };
    for (let i = 0; i < 2; i++) {
      const { duckdb, close } = visit(tables, { init });
      await duckdb.database();
      await duckdb.refresh('orders');
      close();
    }
    expect(asked).toEqual(['1', '2']);
  });

  it('leave nothing of the library in the database when they do not need it', async () => {
    const { rows, query } = visit({ orders: source(csv('a', '1')) });
    await rows();
    await expect(
      query(
        `SELECT DISTINCT schema_name, table_name FROM duckdb_tables() ORDER BY ALL`,
      ),
    ).resolves.toEqual([{ schema_name: 'main', table_name: 'orders' }]);
  });

  describe('with maxAge', () => {
    it('stay as they are until they are older', async () => {
      const load = source(csv('a', '1'), csv('a', '2'));
      const tables = { orders: { source: load, maxAge: 10 * MINUTE } };
      const first = visit(tables);
      await first.rows();
      first.close();

      vi.setSystemTime(NOON + 10 * MINUTE);
      const second = visit(tables);
      await expect(second.rows()).resolves.toEqual([{ a: 1 }]);
      second.close();
      expect(load).toHaveBeenCalledTimes(1);

      vi.setSystemTime(NOON + 10 * MINUTE + 1);
      const third = visit(tables);
      await third.rows();
      await refreshed(third.duckdb);
      await expect(third.rows()).resolves.toEqual([{ a: 2 }]);
      third.close();

      // From now on it counts from this time.
      vi.setSystemTime(NOON + 20 * MINUTE);
      await expect(visit(tables).rows()).resolves.toEqual([{ a: 2 }]);
      expect(load).toHaveBeenCalledTimes(2);
    });

    it('answer queries with the rows that they have while they refresh', async () => {
      let answer!: (file: DuckDBTableFile) => void;
      const slow = new Promise<DuckDBTableFile>(
        (resolve) => (answer = resolve),
      );
      const load = source(csv('a', '1'), slow);
      const tables = { orders: { source: load, maxAge: 0 } };
      const first = visit(tables);
      await first.rows();
      first.close();

      vi.setSystemTime(NOON + 1);
      const { duckdb, rows } = visit(tables);
      await expect(rows()).resolves.toEqual([{ a: 1 }]);
      expect(duckdb.status()).toBe('ready');
      await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(2));
      await expect(rows()).resolves.toEqual([{ a: 1 }]);

      answer(csv('a', '2'));
      await refreshed(duckdb);
      await expect(rows()).resolves.toEqual([{ a: 2 }]);
    });

    it('get only what changed, if they are incremental', async () => {
      const load = source(csv('id,version', '1,1'));
      const { asked, options } = changing(
        csv('id,version', '2,2'),
        csv('id,version'),
      );
      const tables = {
        orders: {
          source: load,
          maxAge: MINUTE,
          incremental: incremental(options),
        },
      };
      const first = visit(tables);
      await first.rows();
      first.close();

      vi.setSystemTime(NOON + 2 * MINUTE);
      const second = visit(tables);
      await second.rows();
      await refreshed(second.duckdb);
      await expect(second.rows()).resolves.toHaveLength(2);
      second.close();

      // Nothing changed, which makes it as new as if something had.
      vi.setSystemTime(NOON + 4 * MINUTE);
      const third = visit(tables);
      await vi.waitFor(
        () =>
          expect(
            third.query(
              `FROM ngx_duckkit.loads WHERE loaded_at >= ${NOON + 4 * MINUTE}`,
            ),
          ).resolves.toHaveLength(1),
        20_000,
      );
      third.close();

      vi.setSystemTime(NOON + 5 * MINUTE);
      await visit(tables).rows();
      expect(asked).toEqual(['1', '2']);
      expect(load).toHaveBeenCalledTimes(1);
    });

    it('are as old as when the rows were asked for, not when they came', async () => {
      const tables = {
        orders: {
          source: vi.fn(async () => {
            vi.setSystemTime(Date.now() + 5 * MINUTE);
            return csv('a', '1');
          }),
          maxAge: 5 * MINUTE,
        },
      };
      const first = visit(tables);
      await first.rows();
      first.close();

      vi.setSystemTime(NOON + 5 * MINUTE + 1);
      const { duckdb, rows } = visit(tables);
      await rows();
      await refreshed(duckdb);
    });

    it.each<[string, DuckDBOptions['tables'], number]>([
      ['nobody knows when they were loaded', undefined, NOON],
      ['the clock was ahead when they were loaded', {}, NOON - MINUTE],
    ])('refresh when %s', async (_, before, now) => {
      const load = source(csv('a', '1'), csv('a', '2'));
      const tables = { orders: { source: load, maxAge: 24 * 60 * MINUTE } };
      const first = visit(before ? tables : { orders: load });
      await first.rows();
      first.close();

      vi.setSystemTime(now);
      const { duckdb, rows } = visit(tables);
      await rows();
      await refreshed(duckdb);
      await expect(rows()).resolves.toEqual([{ a: 2 }]);
    });

    it('refresh each on its own, next to one that is new in this version of the app', async () => {
      const orders = source(csv('a', '1'), csv('a', '2'));
      const prices = source(csv('b', '1'));
      const ponds = source(csv('c', '1'));
      const tables = {
        Orders: { source: orders, maxAge: MINUTE },
        prices: { source: prices, maxAge: 60 * MINUTE },
      };
      const first = visit(tables);
      await first.rows();
      first.close();

      vi.setSystemTime(NOON + 2 * MINUTE);
      const { duckdb, rows } = visit({ ...tables, ponds });
      await expect(rows('ponds')).resolves.toEqual([{ c: 1 }]);
      await refreshed(duckdb);
      await expect(rows()).resolves.toEqual([{ a: 2 }]);
      expect(prices).toHaveBeenCalledTimes(1);
      expect(duckdb.tableVersion('ponds')).toBe(0);
    });

    it('wait for a connection while there is none', async () => {
      const load = source(csv('a', '1'), csv('a', '2'));
      const tables = { orders: { source: load, maxAge: MINUTE } };
      const first = visit(tables);
      await first.rows();
      first.close();

      vi.setSystemTime(NOON + 2 * MINUTE);
      online = false;
      const removeListener = vi.spyOn(globalThis, 'removeEventListener');
      const gone = visit(tables);
      await gone.rows();
      gone.close();
      await vi.waitFor(() =>
        expect(removeListener).toHaveBeenCalledWith(
          'online',
          expect.any(Function),
        ),
      );
      const { duckdb, rows, errors } = visit(tables);
      await expect(rows()).resolves.toEqual([{ a: 1 }]);
      expect(load).toHaveBeenCalledTimes(1);

      online = true;
      dispatchEvent(new Event('online'));
      await refreshed(duckdb);
      await expect(rows()).resolves.toEqual([{ a: 2 }]);
      // Once: the page that is gone asks for nothing.
      expect(load).toHaveBeenCalledTimes(2);
      expect([...errors, ...gone.errors]).toEqual([]);
    });

    it('report a refresh that fails, keep their rows, and try again on the next visit', async () => {
      const load = source(csv('a', '1'), new Error('503'), csv('a', '2'));
      const tables = { orders: { source: load, maxAge: MINUTE } };
      const first = visit(tables);
      await first.rows();
      first.close();

      vi.setSystemTime(NOON + 2 * MINUTE);
      const second = visit(tables);
      await second.rows();
      await vi.waitFor(() => expect(second.errors).toHaveLength(1), 20_000);
      expect(second.errors[0]).toMatchObject({
        code: 'refresh-failed',
        message: '[ngx-duckkit] The table "orders" did not refresh: 503',
      });
      await expect(second.rows()).resolves.toEqual([{ a: 1 }]);
      expect(second.duckdb.status()).toBe('ready');
      second.close();

      const third = visit(tables);
      await third.rows();
      await refreshed(third.duckdb);
      await expect(third.rows()).resolves.toEqual([{ a: 2 }]);
    });

    it('report nothing when the page closes while they refresh', async () => {
      const load = source(csv('a', '1'), new Promise(() => undefined));
      const tables = { orders: { source: load, maxAge: 0 } };
      const first = visit(tables);
      await first.rows();
      first.close();

      vi.setSystemTime(NOON + 1);
      const { rows, close, errors } = visit(tables);
      await rows();
      await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(2));
      close();
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(errors).toEqual([]);
    });

    it('restores lastLoadedAt() from persisted load metadata on a later visit', async () => {
      const load = source(csv('a', '1'));
      const tables = { orders: { source: load, maxAge: 10 * MINUTE } };
      const first = visit(tables);
      await first.rows();
      expect(first.duckdb.lastLoadedAt('orders')()).toBe(NOON);
      first.close();

      vi.setSystemTime(NOON + 2 * MINUTE);
      const second = visit(tables);
      await second.rows();
      expect(second.duckdb.lastLoadedAt('orders')()).toBe(NOON);
      expect(second.duckdb.isRefreshing('orders')()).toBe(false);
    });
  });
});
