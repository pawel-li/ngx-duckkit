import {
  EnvironmentInjector,
  ErrorHandler,
  createEnvironmentInjector,
} from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { textOf } from '../../../testing/files';
import { KeptDuckDB, keepDuckDB } from '../../../testing/node-duckdb';
import { fakeBrowser } from '../../../testing/tabs';
import { tableToRows } from '../../core/rows/rows';
import { sql, toSqlQuery } from '../../core/sql/sql';
import { SqlQueryError } from '../errors/errors';
import { DuckDBTableFile } from '../files/types';
import { incremental } from '../incremental/incremental';
import { ASK_AFTER } from '../instantiate/constants';
import { selfHostedBundles } from '../instantiate/instantiate';
import { DatabaseTabs } from '../tabs/tabs';
import { DuckDB, provideDuckDB } from './duckdb';
import { DuckDBOptions } from './types';

// Each test waits for DuckDB, which takes seconds on a busy machine.
vi.setConfig({ testTimeout: 60_000 });

const csv = (...lines: string[]): DuckDBTableFile => ({
  data: new TextEncoder().encode(`${lines.join('\n')}\n`),
  format: 'csv',
});
const ORDERS = 'CREATE TABLE IF NOT EXISTS orders (id INTEGER, item VARCHAR)';
const CLOSED = {
  name: 'DuckkitError',
  code: 'tab-closed',
  message: expect.stringContaining('A write may be done, or not.'),
};

describe('DuckDB in several tabs', () => {
  let kept: KeptDuckDB;
  beforeAll(() => {
    kept = keepDuckDB();
  });
  afterAll(() => kept.end());

  let browser: ReturnType<typeof fakeBrowser>;
  let open: Set<EnvironmentInjector>;
  /** The workers that tabs have started, the last one at the end. */
  let workers: HeldWorker[];
  /** Which queries the workers hold back, so that DuckDB never gets them. Or which `.wasm` file. */
  let hold: RegExp | undefined;
  let visible: DocumentVisibilityState;

  interface HeldWorker extends EventTarget {
    readonly held: string[];
  }

  beforeEach(async () => {
    await kept.reset();
    browser = fakeBrowser();
    open = new Set();
    workers = [];
    hold = undefined;
    visible = 'hidden';
    vi.stubGlobal(
      'Worker',
      class extends kept.Worker implements HeldWorker {
        readonly held: string[] = [];

        constructor(url: string) {
          super(url);
          workers.push(this);
        }

        override postMessage(
          request: { messageId: number; type: string; data: unknown },
          transfer: ArrayBuffer[],
        ): void {
          const data = Array.isArray(request.data) ? request.data : [];
          const text = data.find((it) => typeof it === 'string') ?? '';
          if (hold?.test(text)) this.held.push(text);
          else super.postMessage(request, transfer);
        }
      },
    );
    vi.spyOn(document, 'visibilityState', 'get').mockImplementation(
      () => visible,
    );
  });

  afterEach(() => {
    for (const page of open) page.destroy();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  /** Opens the app in a tab. */
  function openTab(options: DuckDBOptions = {}, fake = browser.openTab()) {
    const errors: unknown[] = [];
    const page = createEnvironmentInjector(
      [
        provideDuckDB({
          bundles: selfHostedBundles(),
          storage: {
            open: async () => undefined,
            tabs: new DatabaseTabs('app.db', fake),
          },
          init: ({ connection }) => connection.query(ORDERS),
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
    const close = () => {
      open.delete(page);
      page.destroy();
    };
    return {
      fake,
      duckdb,
      /** What went to Angular's `ErrorHandler`. */
      errors,
      query: (text: string, ...changes: string[]) =>
        duckdb.query(toSqlQuery(text), { changes }),
      items: async () =>
        (await duckdb.query(sql`SELECT item FROM orders ORDER BY id`)).map(
          ({ item }) => item,
        ),
      /** How often the tab was told that the table changed. */
      changes: (table = 'orders') => duckdb.tableVersion(table),
      close,
      crash: () => {
        fake.crash();
        close();
      },
    };
  }

  type Tab = ReturnType<typeof openTab>;

  /** Opens tabs that have all started, the first of which runs DuckDB. */
  async function openTabs(count: number, options?: DuckDBOptions) {
    const tabs: Tab[] = [];
    for (let i = 0; i < count; i++) {
      const tab = openTab(options);
      await tab.duckdb.database();
      tabs.push(tab);
    }
    expect(workers).toHaveLength(1);
    return tabs;
  }

  /** Waits until the last worker holds back a query, and lets those that follow through. */
  async function held() {
    await until(() => expect(workers[workers.length - 1].held).toHaveLength(1));
    hold = undefined;
  }

  const until = (check: () => void) => vi.waitFor(check, 20_000);

  /** What a promise rejects with. */
  const failure = (promise: Promise<unknown>) =>
    promise.then(
      () => {
        throw new Error('It did not fail.');
      },
      (error: unknown) => error,
    );

  describe('that are open together', () => {
    it('use one DuckDB, and see what the others write', async () => {
      const [a, b, c] = await openTabs(3);
      await a.query(`INSERT INTO orders VALUES (1, 'duck')`);
      await b.query(`INSERT INTO orders VALUES (2, 'pond')`);
      await c.query(`UPDATE orders SET item = 'swan' WHERE id = 1`);
      for (const { items, duckdb } of [a, b, c]) {
        await expect(items()).resolves.toEqual(['swan', 'pond']);
        expect(duckdb.status()).toBe('ready');
      }
    });

    it('load the tables once, also when all start at the same time', async () => {
      const source = vi.fn(async () => csv('id,item', '1,duck'));
      const init = vi.fn();
      const tabs = Array.from({ length: 4 }, () =>
        openTab({ tables: { orders: source }, init }),
      );
      await expect(
        Promise.all(tabs.map(({ items }) => items())),
      ).resolves.toEqual(tabs.map(() => ['duck']));
      expect(source).toHaveBeenCalledTimes(1);
      expect(workers).toHaveLength(1);
      // For the settings of its own connection.
      expect(init).toHaveBeenCalledTimes(4);
    });

    it('refresh a table that is too old once, for all of them', async () => {
      const source = vi.fn(async () => csv('id,item', '1,duck'));
      const options = { tables: { orders: { source, maxAge: 60_000 } } };
      const earlier = openTab(options);
      await earlier.query('UPDATE ngx_duckkit.loads SET loaded_at = 0');
      earlier.close();

      let answer!: (file: DuckDBTableFile) => void;
      source.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
      const tabs = [openTab(options), openTab(options)];
      // Both have seen how old it is before the first of them has the new rows.
      await Promise.all(tabs.map(({ duckdb }) => duckdb.database()));
      await until(() => expect(source).toHaveBeenCalledTimes(2));
      answer(csv('id,item', '1,swan'));

      for (const { changes, items } of tabs) {
        await until(() => expect(changes()).toBe(1));
        await expect(items()).resolves.toEqual(['swan']);
      }
      // Its turn comes after that of the second tab, which has nothing left to do.
      await browser
        .openTab()
        .locks.request('ngx-duckkit:app.db:refresh:orders', () => undefined);
      expect(source).toHaveBeenCalledTimes(2);
    });

    it('run init one after another', async () => {
      const log: string[] = [];
      const init = (tab: string) => async () => {
        log.push(`${tab} starts`);
        await new Promise((resolve) => setTimeout(resolve, 20));
        log.push(`${tab} ends`);
      };
      await Promise.all(
        ['a', 'b', 'c'].map((tab) =>
          openTab({ init: init(tab) }).duckdb.database(),
        ),
      );
      expect(log).toHaveLength(6);
      for (let i = 0; i < 6; i += 2)
        expect(log[i + 1]).toBe(log[i].replace('starts', 'ends'));
    });

    it('have settings, temporary tables and transactions of their own', async () => {
      const [a, b] = await openTabs(2);
      await a.query(`SET SESSION default_null_order = 'nulls_first'`);
      await a.query('CREATE TEMP TABLE mine AS SELECT 1 AS id');
      await a.query('BEGIN');
      await a.query(`INSERT INTO orders VALUES (1, 'duck')`);

      const setting = `SELECT value FROM duckdb_settings() WHERE name = 'default_null_order'`;
      const [mine] = await a.query(setting);
      const [theirs] = await b.query(setting);
      expect(mine).not.toEqual(theirs);
      await expect(failure(b.query('FROM mine'))).resolves.toMatchObject({
        kind: 'Catalog',
      });
      await expect(b.items()).resolves.toEqual([]);
      await a.query('COMMIT');
      await expect(b.items()).resolves.toEqual(['duck']);
    });

    it('get errors, values and files as from a DuckDB of their own', async () => {
      const [, guest] = await openTabs(2);
      const { duckdb } = guest;
      const error = await failure(guest.query('SELECT itm FROM orders'));
      expect(error).toBeInstanceOf(SqlQueryError);
      expect(error).toMatchObject({
        position: 7,
        candidates: expect.arrayContaining(['item']),
      });

      const [row] = await duckdb.query(
        sql`SELECT ${'Żuraw'} AS name, ${7} AS n, ${true} AS yes, [1, 2] AS list, 12.34::DECIMAL(9, 2) AS price`,
      );
      expect(row).toEqual({
        name: 'Żuraw',
        n: 7,
        yes: true,
        list: [1, 2],
        price: 12.34,
      });
      const rows = await guest.query('SELECT i FROM range(50000) t(i)');
      expect(rows).toHaveLength(50_000);
      expect(rows[49_999]).toEqual({ i: 49_999 });

      const file = await duckdb.toFile(sql`SELECT 1 AS id`, 'orders.csv');
      await expect(textOf(file)).resolves.toBe('id\n1\n');

      const db = await duckdb.database();
      const bytes = new TextEncoder().encode('id\n5\n');
      await db.registerFileBuffer('own.csv', bytes);
      await expect(guest.query(`FROM 'own.csv'`)).resolves.toEqual([{ id: 5 }]);
      await db.dropFiles();
      await expect(
        failure(guest.query(`FROM 'own.csv'`)),
      ).resolves.toBeInstanceOf(SqlQueryError);
    });

    it('can each read in steps, on a connection of its own', async () => {
      const [host, guest] = await openTabs(2);
      await guest.query('CREATE TABLE t AS SELECT i FROM range(5000) t(i)');
      for (const { duckdb } of [host, guest]) {
        const connection = await (await duckdb.database()).connect();
        const rows: unknown[] = [];
        for await (const batch of await connection.send('FROM t ORDER BY i'))
          rows.push(...tableToRows(batch));
        expect(rows).toHaveLength(5000);
        expect(rows[4999]).toEqual({ i: 4999 });
        await connection.close();
      }
    });

    it('do not mind one that closes', async () => {
      const [host, guest, other] = await openTabs(3);
      await guest.query('BEGIN');
      await guest.query(`INSERT INTO orders VALUES (1, 'lost')`);
      guest.close();
      await other.query(`INSERT INTO orders VALUES (2, 'duck')`);
      await expect(host.items()).resolves.toEqual(['duck']);
      expect(workers).toHaveLength(1);
    });

    it('do not mind one whose init fails', async () => {
      const [host] = await openTabs(1);
      const failing = openTab({
        init: ({ connection }) => connection.query('SELECT nothing'),
      });
      await expect(failure(failing.items())).resolves.toMatchObject({
        code: 'start-failed',
      });
      expect(failing.duckdb.status()).toBe('error');
      await expect(host.items()).resolves.toEqual([]);
      expect(host.duckdb.status()).toBe('ready');
    });
  });

  describe('follow the changes of each other', () => {
    it('after a query with changes', async () => {
      const [a, b, c] = await openTabs(3);
      await b.query(`INSERT INTO orders VALUES (1, 'duck')`, 'orders');
      for (const tab of [a, b, c])
        await until(() => expect(tab.changes()).toBe(1));
      // DuckDB does not mind the case of a name.
      await a.query(`DELETE FROM orders`, 'ORDERS', 'totals');
      for (const tab of [a, b, c])
        await until(() => {
          expect(tab.changes()).toBe(2);
          expect(tab.changes('totals')).toBe(1);
        });
    });

    it('not after one that fails, or names no table', async () => {
      const [a, b] = await openTabs(2);
      await failure(a.query(`INSERT INTO nowhere VALUES (1)`, 'orders'));
      await a.query(`INSERT INTO orders VALUES (1, 'duck')`);
      await a.query('SELECT 1', 'last');
      await until(() => expect(b.changes('last')).toBe(1));
      expect([a.changes(), b.changes()]).toEqual([0, 0]);
    });

    it('after one that fails half way', async () => {
      const [a, b] = await openTabs(2);
      await failure(
        a.query(`DELETE FROM orders; SELECT nothing FROM orders`, 'orders'),
      );
      await until(() => expect(b.changes()).toBe(1));
      expect(a.changes()).toBe(1);
    });

    it('after a write whose tab closed before it said how it went', async () => {
      const [host, guest, other] = await openTabs(3);
      hold = /^INSERT/;
      const writing = failure(
        guest.query(`INSERT INTO orders VALUES (1, 'duck')`, 'orders'),
      );
      await held();
      expect(other.changes()).toBe(0);
      guest.close();
      await expect(writing).resolves.toMatchObject({ code: 'destroyed' });
      for (const tab of [host, other])
        await until(() => expect(tab.changes()).toBe(1));
    });

    it('of which nobody knows the tables', async () => {
      const [a, b] = await openTabs(2);
      const schemas = () => [a, b].map((tab) => tab.duckdb.schemaVersion());
      // Both know the table, as something has read its version.
      expect([a.changes(), b.changes()]).toEqual([0, 0]);

      a.duckdb.beginChange()(false);
      a.duckdb.beginChange()(true);
      await until(() => expect(b.changes()).toBe(1));
      expect(a.changes()).toBe(1);
      expect(schemas()).toEqual([1, 1]);

      // One that names its tables changes what lists them too.
      await b.query(`CREATE TABLE ponds (i INTEGER)`, 'ponds');
      await until(() => expect(schemas()).toEqual([2, 2]));
      expect([a.changes(), b.changes()]).toEqual([1, 1]);
    });

    it('of which nobody knows the tables, when the tab closes before it says how it went', async () => {
      const [a, b] = await openTabs(2);
      expect(a.changes()).toBe(0);
      b.duckdb.beginChange();
      // It has to hear of it first.
      await b.query('SELECT 1', 'last');
      await until(() => expect(a.duckdb.schemaVersion()).toBe(1));
      b.close();
      await until(() => expect(a.changes()).toBe(1));
      expect(a.duckdb.schemaVersion()).toBe(2);
    });

    it('after refresh(), which gets a file once', async () => {
      const files = [csv('id,item', '1,duck'), csv('id,item', '1,swan')];
      const source = vi.fn(async () => files.shift() ?? csv('id,item'));
      const [a, b] = await openTabs(2, { tables: { orders: source } });
      await b.duckdb.refresh('orders');
      for (const tab of [a, b]) {
        await until(() => expect(tab.changes()).toBe(1));
        await expect(tab.items()).resolves.toEqual(['swan']);
      }
      expect(source).toHaveBeenCalledTimes(2);
    });
  });

  describe('refresh a table', () => {
    it('one at a time', async () => {
      let running = 0;
      let most = 0;
      let calls = 0;
      const source = async () => {
        most = Math.max(most, ++running);
        await new Promise((resolve) => setTimeout(resolve, 20));
        running--;
        return csv('id,item', `1,${++calls}`);
      };
      const tabs = await openTabs(3, { tables: { orders: source } });
      await Promise.all(tabs.map(({ duckdb }) => duckdb.refresh('orders')));
      expect(calls).toBe(4);
      expect(most).toBe(1);
      for (const { items } of tabs) await expect(items()).resolves.toEqual([4]);
    });

    it('with what changed since any of them did', async () => {
      const asked: string[] = [];
      const files = [
        csv('id,item,version', '1,swan,2'),
        csv('id,item,version', '2,pond,3'),
      ];
      const [a, b] = await openTabs(2, {
        tables: {
          orders: {
            source: async () => csv('id,item,version', '1,duck,1'),
            incremental: incremental({
              key: 'id',
              version: 'version',
              changes: (since) => {
                asked.push(since);
                return async () => files.shift() ?? csv('id,item,version');
              },
            }),
          },
        },
      });
      await a.duckdb.refresh('orders');
      await b.duckdb.refresh('orders');
      expect(asked).toEqual(['1', '2']);
      await expect(a.items()).resolves.toEqual(['swan', 'pond']);
      await until(() => expect(a.changes()).toBe(2));
      await until(() => expect(b.changes()).toBe(2));
    });

    it('that is too old once, whichever of them does it', async () => {
      vi.useFakeTimers({ toFake: ['Date'], now: Date.UTC(2026, 11, 24) });
      try {
        let calls = 0;
        const tables = {
          orders: {
            source: async () => csv('id,item', `1,${++calls}`),
            maxAge: 60_000,
          },
        };
        const [first] = await openTabs(1, { tables });
        first.close();
        vi.setSystemTime(Date.UTC(2026, 11, 25));

        const tabs = Array.from({ length: 3 }, () => openTab({ tables }));
        await Promise.all(tabs.map(({ duckdb }) => duckdb.database()));
        // It has its turn after the others.
        await tabs[0].duckdb.refresh('orders');
        expect(calls).toBe(3);
        for (const { items, errors } of tabs) {
          await expect(items()).resolves.toEqual([3]);
          expect(errors).toEqual([]);
        }
      } finally {
        vi.useRealTimers();
      }
    });
  });

  describe('when the one that runs DuckDB goes', () => {
    const goes: [string, (tab: Tab) => void][] = [
      ['closes', (tab) => tab.close()],
      ['crashes', (tab) => tab.crash()],
    ];

    it.each(goes)(
      'and %s, the next one has all that was written',
      async (_, go) => {
        const [host, a, b] = await openTabs(3);
        await a.query(`INSERT INTO orders VALUES (1, 'duck')`);
        go(host);
        await expect(b.items()).resolves.toEqual(['duck']);
        await a.query(`INSERT INTO orders VALUES (2, 'pond')`);
        await expect(b.items()).resolves.toEqual(['duck', 'pond']);
        expect(workers).toHaveLength(2);
        for (const { duckdb, errors } of [a, b]) {
          expect(duckdb.status()).toBe('ready');
          expect(duckdb.error()).toBeUndefined();
          expect(errors).toEqual([]);
        }
      },
    );

    it.each(goes)('and %s, a query that reads runs again', async (_, go) => {
      const [host, guest] = await openTabs(2);
      await guest.query(`INSERT INTO orders VALUES (1, 'duck')`);
      hold = /^(?:SELECT item|COPY)/;
      const reading = guest.items();
      const saving = guest.duckdb.toFile(sql`FROM orders`, 'orders.csv');
      const arrow = guest.duckdb.queryArrow(sql`FROM orders`);
      await held();
      go(host);
      await expect(reading).resolves.toEqual(['duck']);
      await expect(textOf(await saving)).resolves.toBe('id,item\n1,duck\n');
      expect(tableToRows(await arrow)).toEqual([{ id: 1, item: 'duck' }]);
    });

    it('reads only twice, as the query may be to blame', async () => {
      const [first, second, third] = await openTabs(3);
      hold = /^SELECT item/;
      const reading = failure(third.items());
      await held();
      hold = /^SELECT item/;
      // So that the second one starts DuckDB by itself, before the third.
      visible = 'visible';
      first.close();
      await until(() => expect(workers).toHaveLength(2));
      await held();
      second.close();
      await expect(reading).resolves.toMatchObject(CLOSED);
      await expect(third.items()).resolves.toEqual([]);
    });

    it.each([
      `INSERT INTO orders VALUES (1, 'duck')`,
      // These start as a query that only reads, and must not run twice.
      `WITH one AS (SELECT 1, 'duck') INSERT INTO orders FROM one`,
      `SELECT 1; TRUNCATE orders`,
      // This says so at once, however many comments there are to look past.
      `${'/* a */'.repeat(34)} INSERT INTO orders VALUES (1, 'duck')`,
      // Nested block comments must not hide a write behind a fake SELECT.
      `/* a /* b */ SELECT 1 */ DROP TABLE orders`,
    ])(
      'a write that was under way says that it may be done: %s',
      async (text) => {
        const [host, writer, other] = await openTabs(3);
        hold = /orders/;
        const writing = failure(writer.query(text, 'orders'));
        await held();
        host.close();
        await expect(writing).resolves.toMatchObject(CLOSED);
        // So what shows the table looks again.
        for (const tab of [writer, other])
          await until(() => expect(tab.changes()).toBe(1));
        await expect(writer.items()).resolves.toEqual([]);
        expect(writer.duckdb.status()).toBe('ready');
      },
    );

    it('retries a read after nested block comments when the host closes', async () => {
      const [host, guest] = await openTabs(2);
      hold = /orders/;
      const reading = guest.query(
        `/* a /* b */ c */ SELECT item FROM orders ORDER BY id`,
      );
      await held();
      host.close();
      await expect(reading).resolves.toEqual([]);
      expect(workers).toHaveLength(2);
    });

    it('retries reads containing DML keywords in strings, semicolons in strings, or unreserved aliases', async () => {
      const [host, guest] = await openTabs(2);
      hold = /orders/;
      const reading = guest.query(
        `SELECT id, item AS update FROM orders WHERE item LIKE '%update%' AND item <> 'a; b'`,
      );
      await held();
      host.close();
      await expect(reading).resolves.toEqual([]);
      expect(workers).toHaveLength(2);
    });

    it('does not retry a WITH ... UPDATE write when the host closes', async () => {
      const [host, guest] = await openTabs(2);
      hold = /orders/;
      const writing = failure(
        guest.query(`WITH a AS (SELECT 1 AS x) UPDATE orders SET item = 'x'`),
      );
      await held();
      host.close();
      await expect(writing).resolves.toMatchObject({ code: 'tab-closed' });
    });

    it('a write that had not begun runs once', async () => {
      const [host, guest] = await openTabs(2);
      hold = /^SELECT item/;
      const reading = guest.items();
      const writing = guest.query(
        `INSERT INTO orders VALUES (1, 'duck')`,
        'orders',
      );
      await held();
      host.close();
      await writing;
      await reading;
      await expect(guest.items()).resolves.toEqual(['duck']);
      expect(guest.changes()).toBe(1);
    });

    it('one that had not begun, and is cancelled, does not run', async () => {
      const [host, guest] = await openTabs(2);
      hold = /^SELECT item/;
      const reading = guest.items();
      const stop = new AbortController();
      const writing = failure(
        guest.duckdb.query(sql`INSERT INTO orders VALUES (1, 'duck')`, {
          signal: stop.signal,
        }),
      );
      await held();
      stop.abort(new Error('changed my mind'));
      host.close();
      await expect(writing).resolves.toMatchObject({
        message: 'changed my mind',
      });
      await expect(reading).resolves.toEqual([]);
      await expect(guest.items()).resolves.toEqual([]);
    });

    it('a refresh starts over in the next one', async () => {
      let calls = 0;
      let answer: ((file: DuckDBTableFile) => void) | undefined;
      const source = () =>
        ++calls === 2
          ? new Promise<DuckDBTableFile>((resolve) => (answer = resolve))
          : Promise.resolve(csv('id,item', `1,${calls}`));
      const [host, guest] = await openTabs(2, { tables: { orders: source } });
      const refreshing = guest.duckdb.refresh('orders');
      await until(() => expect(calls).toBe(2));
      host.close();
      await refreshing;
      answer?.(csv('id,item', '1,late'));
      expect(calls).toBe(3);
      await expect(guest.items()).resolves.toEqual([3]);
      expect(guest.changes()).toBe(1);
    });

    it('one that was just starting starts again', async () => {
      const [host] = await openTabs(1);
      let runs = 0;
      const { duckdb, items } = openTab({
        init: ({ connection }) =>
          ++runs === 1
            ? new Promise(() => undefined)
            : connection.query(ORDERS),
      });
      const reading = items();
      await until(() => expect(runs).toBe(1));
      expect(duckdb.status()).toBe('loading');
      host.close();
      await expect(reading).resolves.toEqual([]);
      expect(runs).toBe(2);
      expect(duckdb.status()).toBe('ready');
    });

    it('as the file of DuckDB does not reach it, the next one starts by itself', async () => {
      vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
      vi.stubGlobal('fetch', async () => new Response(null, { status: 404 }));
      const ended = vi.spyOn(kept.Worker.prototype, 'terminate');
      hold = /\.wasm$/;
      const host = openTab();
      const starting = failure(host.duckdb.database());
      await held();
      const next = openTab();
      const reading = next.items();
      // It has said hello, and waits for the first one.
      await until(() => expect(browser.locksOf(next.fake)).toHaveLength(1));
      expect(workers).toHaveLength(1);

      vi.advanceTimersByTime(ASK_AFTER * 1000);

      await expect(starting).resolves.toMatchObject({
        code: 'start-failed',
        message: expect.stringMatching(
          /DuckDB did not load from .*\.wasm: the server answered with status 404\.$/,
        ),
      });
      expect(ended.mock.contexts).toEqual([workers[0]]);
      await expect(reading).resolves.toEqual([]);
      expect(workers).toHaveLength(2);

      // The first one goes on as a guest.
      expect(host.duckdb.status()).toBe('error');
      await expect(host.items()).resolves.toEqual([]);
      expect(host.duckdb.status()).toBe('ready');
      expect(workers).toHaveLength(2);
    });

    it('waits for a query to start it again in the background, and not in front', async () => {
      const [host, guest] = await openTabs(2);
      host.close();
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(workers).toHaveLength(1);
      expect(guest.duckdb.status()).toBe('ready');
      await guest.items();
      expect(workers).toHaveLength(2);

      const next = openTab();
      await next.duckdb.database();
      visible = 'visible';
      guest.close();
      await until(() => expect(workers).toHaveLength(3));
      await until(() => expect(next.duckdb.status()).toBe('ready'));
    });

    it('has the others say so when it was the worker that failed', async () => {
      const [host, guest] = await openTabs(2);
      hold = /^SELECT item/;
      const reading = failure(guest.items());
      await held();
      workers[0].dispatchEvent(
        new ErrorEvent('error', { message: 'out of memory' }),
      );
      const failed = {
        code: 'worker-failed',
        message: '[ngx-duckkit] The DuckDB worker failed: out of memory',
      };
      await expect(reading).resolves.toMatchObject(failed);
      for (const { duckdb } of [host, guest]) {
        await until(() => expect(duckdb.status()).toBe('error'));
        expect(duckdb.error()).toMatchObject(failed);
      }
      // The next query starts it again, for both.
      await expect(guest.items()).resolves.toEqual([]);
      await expect(host.items()).resolves.toEqual([]);
      expect(workers).toHaveLength(2);
    });
  });

  describe('restart()', () => {
    it.each([
      ['the one that runs it', 0],
      ['another one', 1],
    ])('ends DuckDB for all, when %s calls it', async (_, caller) => {
      // Before the library takes it.
      const ended = vi.spyOn(kept.Worker.prototype, 'terminate');
      const tabs = await openTabs(3);
      await tabs[2].query(`INSERT INTO orders VALUES (1, 'duck')`);
      hold = /stuck/;
      const stuck = failure(tabs[2].query(`SELECT 'stuck'`));
      await held();

      tabs[caller].duckdb.restart();
      const restarted = {
        code: 'worker-failed',
        message: expect.stringContaining('DuckDB.restart() ended DuckDB'),
      };
      expect(await stuck).toMatchObject(restarted);
      for (const { duckdb } of tabs) {
        await until(() => expect(duckdb.status()).toBe('error'));
        expect(duckdb.error()).toMatchObject(restarted);
      }
      expect(ended.mock.contexts).toContain(workers[0]);
      // The database is a file here, so what was saved is there.
      for (const tab of tabs)
        await expect(tab.items()).resolves.toEqual(['duck']);
      expect(workers).toHaveLength(2);
    });
  });

  describe('a query on a connection of the app itself', () => {
    it.each([
      ['the tab that runs DuckDB', 0],
      ['another tab', 1],
    ])('fails in %s when the worker does, and later ones too', async (_, i) => {
      vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const tabs = await openTabs(2);
      const connection = await (await tabs[i].duckdb.database()).connect();
      hold = /stuck/;
      const stuck = failure(connection.query(`SELECT 'stuck'`));
      await held();
      workers[0].dispatchEvent(
        new ErrorEvent('error', { message: 'out of memory' }),
      );
      const message = '[ngx-duckkit] The DuckDB worker failed: out of memory';
      expect(await stuck).toMatchObject({ message });
      expect(await failure(connection.query('SELECT 1'))).toMatchObject({
        message,
      });
      expect(await failure(connection.close())).toMatchObject({ message });
    });
  });

  describe('when DuckDB is broken', () => {
    /** Has the first worker run a DuckDB of its own, as a trap would break it for all tests. */
    let own: KeptDuckDB;
    beforeEach(() => {
      own = keepDuckDB();
      const Shared = Worker;
      vi.stubGlobal('Worker', function (this: unknown, url: string) {
        const worker =
          workers.length > 0
            ? new Shared(url)
            : (new own.Worker(url) as unknown as HeldWorker);
        if (workers.length === 0) workers.push(worker as HeldWorker);
        return worker;
      });
    });
    afterEach(() => own.end());

    async function breakIt({ duckdb }: Tab) {
      const connection = await duckdb.connection();
      const statement = await connection.prepare('SELECT ?::VARCHAR');
      await expect(statement.query('x'.repeat(2_000_000))).rejects.toThrow(
        'memory access out of bounds',
      );
    }

    it.each([
      ['the one that runs it', 0],
      ['another one', 1],
    ])('is replaced when %s finds out', async (_, finder) => {
      const ended = vi.spyOn(own.Worker.prototype, 'terminate');
      const tabs = await openTabs(3);
      await breakIt(tabs[1]);
      const failed = {
        code: 'worker-failed',
        message:
          '[ngx-duckkit] The DuckDB worker failed: memory access out of bounds',
      };
      await expect(failure(tabs[finder].items())).resolves.toMatchObject(
        failed,
      );
      for (const { duckdb } of tabs) {
        await until(() => expect(duckdb.status()).toBe('error'));
        expect(duckdb.error()).toMatchObject(failed);
      }
      expect(ended.mock.contexts).toContain(workers[0]);
      for (const tab of tabs) await expect(tab.items()).resolves.toEqual([]);
      expect(workers).toHaveLength(2);
    });

    it('is replaced when a tab cannot even connect', async () => {
      const [host] = await openTabs(1);
      await breakIt(host);
      const next = openTab();
      await failure(next.items());
      await expect(next.items()).resolves.toEqual([]);
      expect(workers).toHaveLength(2);
    });
  });

  it('gives DuckDB to the others while a page is in the back/forward cache', async () => {
    const [host, guest] = await openTabs(2);
    host.fake.page.dispatchEvent(new Event('pagehide'));
    await expect(guest.items()).resolves.toEqual([]);
    await guest.query(`INSERT INTO orders VALUES (1, 'duck')`, 'orders');
    expect(workers).toHaveLength(2);
    expect(host.changes()).toBe(0);

    host.fake.page.dispatchEvent(new Event('pageshow'));
    // It has heard nothing meanwhile, so it looks at all tables again.
    await until(() => expect(host.changes()).toBe(1));
    await expect(host.items()).resolves.toEqual(['duck']);
    expect(workers).toHaveLength(2);
  });
});
