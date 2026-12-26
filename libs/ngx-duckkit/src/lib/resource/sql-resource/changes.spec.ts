import { ApplicationRef, computed } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { nodeDuckDB, startBlockingDuckDB } from '../../../testing/node-duckdb';
import { sql, toSqlQuery } from '../../core/sql/sql';
import { DuckDB, provideDuckDB } from '../../database/duckdb/duckdb';
import { sqlResource } from './sql-resource';

// Each test waits for DuckDB, which takes seconds on a busy machine.
vi.setConfig({ testTimeout: 30_000 });

describe('DuckDB.query({ changes })', () => {
  let blocking: Awaited<ReturnType<typeof startBlockingDuckDB>>;
  /** What DuckDB ran that contains each text, prepared or not. */
  let runs: (text: string) => number;
  /** Holds the next query that contains `text` back, from when it is `sent` until `release()`. */
  let hold: (text: string) => { sent: Promise<void>; release: () => void };

  beforeAll(async () => {
    blocking = await startBlockingDuckDB();
  }, 30_000);

  beforeEach(() => {
    const { db, calls } = nodeDuckDB(blocking);
    runs = (text) =>
      [...calls.queries, ...calls.prepared.map((call) => call.text)].filter(
        (query) => query.includes(text),
      ).length;
    const held = new Map<string, { sent: () => void; open: Promise<void> }>();
    hold = (text) => {
      let release!: () => void;
      const open = new Promise<void>((resolve) => (release = resolve));
      const sent = new Promise<void>((resolve) =>
        held.set(text, { sent: resolve, open }),
      );
      return { sent, release };
    };
    const connect = db.connect.bind(db);
    db.connect = async () => {
      const connection = await connect();
      const query = connection.query.bind(connection);
      connection.query = async (text: string) => {
        for (const [part, { sent, open }] of held) {
          if (!text.includes(part)) continue;
          held.delete(part);
          sent();
          await open;
        }
        return query(text);
      };
      return connection;
    };
    TestBed.configureTestingModule({
      providers: [
        provideDuckDB({
          instantiate: async () => db,
          // Neither is in `tables`: any table will do.
          init: ({ connection }) =>
            connection.query(`
              CREATE OR REPLACE TABLE orders AS SELECT * FROM (VALUES (1, 'open'), (2, 'open')) t(id, status);
              CREATE OR REPLACE TABLE notes (id INTEGER PRIMARY KEY, text VARCHAR)`),
        }),
      ],
    });
  });

  const settle = () => TestBed.inject(ApplicationRef).whenStable();
  const openOrders = () =>
    TestBed.runInInjectionContext(() =>
      sqlResource<{ id: number }>(
        ({ sql, table }) =>
          sql`SELECT id FROM ${table('orders')} WHERE status = 'open' ORDER BY id`,
        { defaultValue: [] },
      ),
    );
  const notes = () =>
    TestBed.runInInjectionContext(() =>
      sqlResource<{ text: string }>(
        ({ sql, table }) => sql`SELECT text FROM ${table('notes')} ORDER BY id`,
        { defaultValue: [] },
      ),
    );

  it('runs the queries again that name a table it wrote to, and no others', async () => {
    const duckdb = TestBed.inject(DuckDB);
    const orders = openOrders();
    const texts = notes();
    await settle();
    expect(orders.value()).toEqual([{ id: 1 }, { id: 2 }]);

    await duckdb.query(
      sql`UPDATE orders SET status = ${'paid'} WHERE id = ${1}`,
      { changes: ['orders'] },
    );
    await settle();

    expect(orders.value()).toEqual([{ id: 2 }]);
    expect(texts.value()).toEqual([]);
    expect(runs('SELECT id FROM')).toBe(2);
    expect(runs('SELECT text FROM')).toBe(1);
  });

  it('leaves them as they are without it, as DuckDB does not say what a query changed', async () => {
    const orders = openOrders();
    await settle();

    await TestBed.inject(DuckDB).query(sql`DELETE FROM orders`);
    await settle();
    expect(orders.value()).toEqual([{ id: 1 }, { id: 2 }]);

    orders.reload();
    await settle();
    expect(orders.value()).toEqual([]);
  });

  it('takes several tables, each in any case, and one that nothing shows', async () => {
    const orders = openOrders();
    const texts = notes();
    await settle();

    await TestBed.inject(DuckDB).query(
      sql`DELETE FROM orders WHERE id = 1; INSERT INTO notes VALUES (1, 'gone')`,
      { changes: ['ORDERS', 'Notes', 'archive'] },
    );
    await settle();

    expect(orders.value()).toEqual([{ id: 2 }]);
    expect(texts.value()).toEqual([{ text: 'gone' }]);
  });

  it('gives the rows of RETURNING as without it', async () => {
    await expect(
      TestBed.inject(DuckDB).query(
        sql`INSERT INTO notes VALUES (${7}, ${'new'}) RETURNING id, text`,
        { changes: ['notes'] },
      ),
    ).resolves.toEqual([{ id: 7, text: 'new' }]);
  });

  it('follows each of several writes in a row, and ends with the last', async () => {
    const duckdb = TestBed.inject(DuckDB);
    const texts = notes();
    await settle();

    await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        duckdb.query(sql`INSERT INTO notes VALUES (${i}, ${`note ${i}`})`, {
          changes: ['notes'],
        }),
      ),
    );
    await settle();

    expect(texts.value()).toHaveLength(20);
    expect(texts.value().at(-1)).toEqual({ text: 'note 19' });
  });

  it('runs nothing again after a write that failed', async () => {
    const duckdb = TestBed.inject(DuckDB);
    const texts = notes();
    await settle();

    await expect(
      duckdb.query(sql`INSERT INTO notes VALUES (1, 'a'), (1, 'b')`, {
        changes: ['notes'],
      }),
    ).rejects.toMatchObject({ code: 'query-failed', kind: 'Constraint' });
    await settle();

    expect(duckdb.tableVersion('notes')).toBe(0);
    expect(runs('SELECT text FROM')).toBe(1);
    expect(texts.value()).toEqual([]);
  });

  it('shows what the first statements wrote when a later one fails, as DuckDB keeps it', async () => {
    const texts = notes();
    await settle();

    await expect(
      TestBed.inject(DuckDB).query(
        sql`INSERT INTO notes VALUES (1, 'kept'); INSERT INTO missing VALUES (1)`,
        { changes: ['notes'] },
      ),
    ).rejects.toMatchObject({ code: 'query-failed', identifier: 'missing' });
    await settle();

    expect(texts.value()).toEqual([{ text: 'kept' }]);
  });

  it('follows a write that was running when its signal aborted, as DuckDB finishes it', async () => {
    const texts = notes();
    await settle();
    const abort = new AbortController();
    const { sent, release } = hold('INSERT INTO notes');

    const write = TestBed.inject(DuckDB).query(
      sql`INSERT INTO notes VALUES (1, 'late')`,
      { changes: ['notes'], signal: abort.signal },
    );
    await sent;
    abort.abort('left the page');
    await expect(write).rejects.toBe('left the page');
    expect(texts.value()).toEqual([]);

    release();
    await vi.waitFor(async () => {
      await settle();
      expect(texts.value()).toEqual([{ text: 'late' }]);
    });
  });

  it('changes nothing for a write aborted before its turn', async () => {
    const duckdb = TestBed.inject(DuckDB);
    await duckdb.database();
    const { sent, release } = hold('SELECT 1');
    const first = duckdb.query(sql`SELECT 1 AS a`);
    await sent;
    const abort = new AbortController();
    const write = duckdb.query(sql`INSERT INTO notes VALUES (1, 'never')`, {
      changes: ['notes'],
      signal: abort.signal,
    });
    abort.abort('stopped');
    await expect(write).rejects.toBe('stopped');

    release();
    await first;
    await expect(duckdb.query(sql`FROM notes`)).resolves.toEqual([]);
    expect(duckdb.tableVersion('notes')).toBe(0);
  });

  it('shows the rows of before until the new ones are there, with keepPrevious', async () => {
    const orders = TestBed.runInInjectionContext(() =>
      sqlResource<{ n: number }>(
        ({ sql, table }) =>
          sql`SELECT count(*) AS n FROM ${table('orders')} -- count`,
        { defaultValue: [], keepPrevious: true },
      ),
    );
    const count = computed(() => orders.value()[0]?.n);
    await settle();
    expect(count()).toBe(2);
    const { sent, release } = hold('-- count');

    await TestBed.inject(DuckDB).query(sql`DELETE FROM orders WHERE id = 1`, {
      changes: ['orders'],
    });
    TestBed.tick();
    await sent;
    expect(orders.isLoading()).toBe(true);
    expect(count()).toBe(2);

    release();
    await settle();
    expect(count()).toBe(1);
  });

  it('takes text from toSqlQuery() too', async () => {
    const orders = openOrders();
    await settle();
    await TestBed.inject(DuckDB).query(toSqlQuery('DELETE FROM orders'), {
      changes: ['orders'],
    });
    await settle();
    expect(orders.value()).toEqual([]);
  });

  it('does not bump changes when a single failing statement has a semicolon in a string', async () => {
    const duckdb = TestBed.inject(DuckDB);
    const texts = notes();
    await settle();

    await expect(
      duckdb.query(sql`INSERT INTO notes VALUES (1, 'a; b'), (1, 'c')`, {
        changes: ['notes'],
      }),
    ).rejects.toMatchObject({ code: 'query-failed', kind: 'Constraint' });
    await settle();

    expect(duckdb.tableVersion('notes')).toBe(0);
    expect(texts.value()).toEqual([]);
  });

  it('tracks schema-qualified tables separately from main without collision', async () => {
    const duckdb = TestBed.inject(DuckDB);
    await duckdb.exec(
      sql`CREATE SCHEMA analytics; CREATE TABLE analytics.orders AS SELECT 10 AS id`,
    );
    const mainOrders = TestBed.runInInjectionContext(() =>
      sqlResource<{ id: number }>(
        ({ sql, table }) =>
          sql`SELECT id FROM ${table('main', 'orders')} ORDER BY id`,
        { defaultValue: [] },
      ),
    );
    const analyticsOrders = TestBed.runInInjectionContext(() =>
      sqlResource<{ id: number }>(
        ({ sql, table }) =>
          sql`SELECT id FROM ${table('analytics', 'orders')} ORDER BY id`,
        { defaultValue: [] },
      ),
    );
    await settle();
    expect(mainOrders.value()).toEqual([{ id: 1 }, { id: 2 }]);
    expect(analyticsOrders.value()).toEqual([{ id: 10 }]);

    await duckdb.exec(sql`INSERT INTO analytics.orders VALUES (20)`, {
      changes: [['analytics', 'orders']],
    });
    await settle();
    expect(analyticsOrders.value()).toEqual([{ id: 10 }, { id: 20 }]);
    expect(duckdb.tableVersion('orders')).toBe(0);

    await duckdb.exec(sql`DELETE FROM orders WHERE id = 2`, {
      changes: ['orders'],
    });
    await settle();
    expect(mainOrders.value()).toEqual([{ id: 1 }]);
    expect(duckdb.tableVersion('analytics', 'orders')).toBe(1);
    expect(duckdb.tableVersion('main', 'orders')).toBe(1);
  });
});
