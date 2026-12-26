import {
  EnvironmentInjector,
  InjectionToken,
  createEnvironmentInjector,
  inject,
} from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { nodeDuckDB, startBlockingDuckDB } from '../../../testing/node-duckdb';
import { DuckkitError } from '../../core/errors/errors';
import { sql, toSqlQuery } from '../../core/sql/sql';
import { DuckDB, provideDuckDB } from '../duckdb/duckdb';
import { DuckDBOptions } from '../duckdb/types';
import { DuckDBTableFile, DuckDBTableFormat } from '../files/types';
import { WORKER_FAILURES } from '../instantiate/constants';
import { incremental } from './incremental';
import { IncrementalOptions } from './types';

// Each test waits for DuckDB, which takes seconds on a busy machine.
vi.setConfig({ testTimeout: 30_000 });

type Answer = DuckDBTableFile | Promise<DuckDBTableFile>;
type Rows = readonly Record<string, unknown>[];

const file = (text: string, format: DuckDBTableFormat): DuckDBTableFile => ({
  data: new TextEncoder().encode(text),
  format,
});
const csv = (...lines: string[]) => file(`${lines.join('\n')}\n`, 'csv');
const json = (rows: Rows) => file(JSON.stringify(rows), 'json');

/** Numbers from 0 to 1 that look random, and are the same ones each time for a seed. */
function randomNumbers(seed: number): () => number {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let next = Math.imul(seed ^ (seed >>> 15), seed | 1);
    next ^= next + Math.imul(next ^ (next >>> 7), next | 61);
    return ((next ^ (next >>> 14)) >>> 0) / 2 ** 32;
  };
}

const ORDERS = [
  { id: 1, status: 'open', version: 10 },
  { id: 2, status: 'open', version: 20 },
  { id: 3, status: 'paid', version: 30 },
];

describe('DuckDB.refresh() of an incremental table', () => {
  let blocking: Awaited<ReturnType<typeof startBlockingDuckDB>>;
  beforeAll(async () => {
    blocking = await startBlockingDuckDB();
  }, 60_000);

  /**
   * A server that gives the whole table with each of `whole`, the last of them again and again,
   * and with each of `changes` what changed.
   */
  function setup(
    whole: (() => Answer)[],
    changes: (() => Answer)[] = [],
    how: Partial<IncrementalOptions> = {},
    options: DuckDBOptions = {},
  ) {
    const { db, calls } = nodeDuckDB(blocking);
    const asked: string[] = [];
    const load = vi.fn(async () =>
      (whole.length > 1 ? whole.shift() : whole[0])?.(),
    );
    const child = createEnvironmentInjector(
      [
        provideDuckDB({
          instantiate: async () => db,
          tables: {
            orders: {
              source: load as () => Promise<DuckDBTableFile>,
              incremental: incremental({
                key: 'id',
                version: 'version',
                changes: (since) => {
                  asked.push(since);
                  const next = changes.shift();
                  return async () =>
                    next?.() ?? expect.unreachable('No more changes.');
                },
                ...how,
              }),
            },
          },
          ...options,
        }),
      ],
      TestBed.inject(EnvironmentInjector),
    );
    const duckdb = child.get(DuckDB);
    return {
      duckdb,
      child,
      calls,
      /** The versions from which on the server was asked for changes. */
      asked,
      /** Gives the whole table. */
      load,
      /** Once DuckDB runs, as a call that starts it loads the whole table. */
      refresh: async () => {
        await duckdb.database();
        await duckdb.refresh('orders');
      },
      rows: (columns = '*', order = 'id') =>
        duckdb.query(
          toSqlQuery(`SELECT ${columns} FROM orders ORDER BY ${order}`),
        ),
      /** How often what shows the table had to run again. */
      runs: () => duckdb.tableVersion('orders'),
    };
  }

  const caught = (promise: Promise<unknown>) =>
    promise.then(
      () => expect.unreachable('It did not reject.'),
      (error: unknown) => error as DuckkitError,
    );

  describe('gets only what changed', () => {
    it('and changes, adds and deletes those rows', async () => {
      const { refresh, rows, asked, load, runs } = setup(
        [() => json(ORDERS)],
        [
          () =>
            json([
              { id: 2, status: 'paid', version: 40, deleted: false },
              { id: 3, status: 'paid', version: 50, deleted: true },
              { id: 4, status: 'open', version: 60, deleted: false },
            ]),
        ],
        { deleted: 'deleted' },
      );
      await expect(rows()).resolves.toEqual(ORDERS);

      await expect(refresh()).resolves.toBeUndefined();

      await expect(rows()).resolves.toEqual([
        { id: 1, status: 'open', version: 10 },
        { id: 2, status: 'paid', version: 40 },
        { id: 4, status: 'open', version: 60 },
      ]);
      expect(asked).toEqual(['30']);
      expect(load).toHaveBeenCalledTimes(1);
      expect(runs()).toBe(1);
    });

    it('each time from the last change on, also when that deleted a row', async () => {
      const { refresh, rows, asked } = setup(
        [() => json(ORDERS)],
        [
          () => json([{ id: 1, status: 'paid', version: 31 }]),
          () => json([{ id: 2, version: 45, gone: true }]),
          () => json([{ id: 5, status: 'open', version: 46 }]),
        ],
        { deleted: 'gone' },
      );
      for (let i = 0; i < 3; i++) await refresh();

      await expect(rows()).resolves.toEqual([
        { id: 1, status: 'paid', version: 31 },
        { id: 3, status: 'paid', version: 30 },
        { id: 5, status: 'open', version: 46 },
      ]);
      expect(asked).toEqual(['30', '31', '45']);
    });

    it('and a second change at the same version, as within a second, to null and from it', async () => {
      const { refresh, rows, asked, runs } = setup(
        [
          () =>
            json([
              { id: 1, note: 'call back', by: null, version: 10 },
              { id: 2, note: 'done', by: 'Ola', version: 10 },
            ]),
        ],
        [
          () =>
            json([
              { id: 1, note: 'call back', by: 'Ola', version: 10 },
              { id: 2, note: null, by: 'Ola', version: 10 },
            ]),
        ],
      );
      await refresh();

      await expect(rows()).resolves.toEqual([
        { id: 1, note: 'call back', by: 'Ola', version: 10 },
        { id: 2, note: null, by: 'Ola', version: 10 },
      ]);
      expect(asked).toEqual(['10']);
      expect(runs()).toBe(1);
    });

    it('from the second call on, when the first one starts DuckDB with the whole table', async () => {
      const { duckdb, rows, asked, load } = setup(
        [() => json(ORDERS)],
        [() => json([{ id: 1, status: 'paid', version: 31 }])],
      );
      await duckdb.refresh('orders');
      expect(asked).toEqual([]);

      await duckdb.refresh('orders');
      await expect(rows('status')).resolves.toEqual([
        { status: 'paid' },
        { status: 'open' },
        { status: 'paid' },
      ]);
      expect(asked).toEqual(['30']);
      expect(load).toHaveBeenCalledTimes(1);
    });

    it.each<[DuckDBTableFormat, string, string]>([
      [
        'csv',
        'id,name,version\n1,Teal,1\n2,Smew,2\n',
        'id,name,version\n2,"Żuraw, mały",3\n',
      ],
      [
        'tsv',
        'id\tname\tversion\n1\tTeal\t1\n2\tSmew\t2\n',
        'id\tname\tversion\n2\tŻuraw, mały\t3\n',
      ],
      [
        'json',
        '[{"id":1,"name":"Teal","version":1},{"id":2,"name":"Smew","version":2}]',
        '[{"id":2,"name":"Żuraw, mały","version":3}]',
      ],
      [
        'jsonl',
        '{"id":1,"name":"Teal","version":1}\n{"id":2,"name":"Smew","version":2}\n',
        '{"id":2,"name":"Żuraw, mały","version":3}\n',
      ],
      [
        'ndjson',
        '{"id":1,"name":"Teal","version":1}\n{"id":2,"name":"Smew","version":2}\n',
        '{"id":2,"name":"Żuraw, mały","version":3}',
      ],
    ])('from a file in %s', async (format, whole, changes) => {
      const { refresh, rows, load, calls } = setup(
        [() => file(whole, format)],
        [() => file(changes, format)],
      );
      await refresh();

      await expect(rows()).resolves.toEqual([
        { id: 1, name: 'Teal', version: 1 },
        { id: 2, name: 'Żuraw, mały', version: 3 },
      ]);
      expect(load).toHaveBeenCalledTimes(1);
      expect(calls.files.size).toBe(0);
    });

    it('from Parquet files, in a format of its own', async () => {
      const { db } = nodeDuckDB(blocking);
      const connection = await db.connect();
      const parquet = async (query: string) => {
        await db.registerFileBuffer('made.parquet', new Uint8Array(0));
        await connection.query(
          `COPY (${query}) TO 'made.parquet' (FORMAT parquet, USE_TMP_FILE false)`,
        );
        const data = await db.copyFileToBuffer('made.parquet');
        await db.dropFile('made.parquet');
        return { data, format: 'parquet' } as const;
      };
      const whole = await parquet(
        `SELECT 1 AS id, 7.25::DECIMAL(9, 2) AS price, TIMESTAMP '2026-12-23 10:00:00' AS version`,
      );
      const changes = await parquet(
        `SELECT 1::BIGINT AS id, 8.5::DOUBLE AS price, TIMESTAMP '2026-12-23 11:00:00' AS version`,
      );
      const { refresh, rows, asked, load } = setup(
        [() => whole],
        [() => changes],
      );
      await refresh();

      await expect(
        rows('id, price::DOUBLE AS price, typeof(price) AS type'),
      ).resolves.toEqual([{ id: 1, price: 8.5, type: 'DECIMAL(9,2)' }]);
      expect(asked).toEqual(['2026-12-23T10:00:00.000000Z']);
      expect(load).toHaveBeenCalledTimes(1);
    });

    it('from the URL that changes() gives', async () => {
      const fetched = vi.fn<typeof fetch>(
        async () => new Response('id,status,version\n2,paid,21\n'),
      );
      vi.stubGlobal('fetch', fetched);
      try {
        const { refresh, rows } = setup([() => json(ORDERS)], [], {
          changes: (since) => `https://example.com/orders.csv?since=${since}`,
        });
        await refresh();

        await expect(rows('status')).resolves.toEqual([
          { status: 'open' },
          { status: 'paid' },
          { status: 'paid' },
        ]);
        expect(fetched).toHaveBeenCalledExactlyOnceWith(
          'https://example.com/orders.csv?since=30',
          expect.objectContaining({ cache: 'no-cache' }),
        );
      } finally {
        vi.unstubAllGlobals();
      }
    });

    it('with an injection context for changes() and for the loader that it gives', async () => {
      const TOKEN = new InjectionToken('TOKEN', { factory: () => 'paid' });
      const { refresh, rows } = setup([() => json(ORDERS)], [], {
        changes: () => {
          const outer = inject(TOKEN);
          return async ({ refresh }) =>
            json([
              { id: 1, status: outer, version: 31 },
              { id: 2, status: inject(TOKEN) + refresh, version: 32 },
            ]);
        },
      });
      await refresh();
      await expect(rows('status')).resolves.toEqual([
        { status: 'paid' },
        { status: 'paidtrue' },
        { status: 'paid' },
      ]);
    });
  });

  describe('gives what the whole table would', () => {
    interface Item {
      shop: string;
      id: number;
      name: string | null;
      price: number | null;
      paid: boolean;
      version: number;
    }
    type Change = Item & { deleted: boolean };

    // Text that looks like something else, and what a CSV file has to quote.
    const NAMES = [
      null,
      'Żuraw',
      '007',
      '1e5',
      'true',
      '2026-12-24',
      '10:30',
      'null',
      'a, "b"',
      'two\nlines',
      " it's ",
    ];
    const PRICES = [null, 0, 7, -1, 2.5, 1e6];

    const toCsv = (rows: readonly object[]) => {
      const cell = (value: unknown) =>
        value === null ? '' : `"${String(value).replaceAll('"', '""')}"`;
      return csv(
        'shop,id,name,price,paid,version,deleted',
        ...rows.map((row) => Object.values(row).map(cell).join()),
      );
    };

    it.each([
      { format: 'json', seed: 1, price: 0.5 },
      { format: 'json', seed: 2, price: 1 },
      { format: 'csv', seed: 3, price: 0.5 },
      { format: 'csv', seed: 4, price: 1 },
    ])('after changes at random: %j', async ({ format, seed, price }) => {
      const random = randomNumbers(seed);
      const upTo = (count: number) => Math.floor(random() * count);
      const oneOf = <T>(values: readonly T[]) => values[upTo(values.length)];

      let version = 1;
      // This one stays as it is, so that a file with the whole table always shows the types. With
      // a price of 1, that is a number without decimals until one with them comes.
      const first = { shop: 'A', id: 0, name: 'Teal', price, paid: true };
      const items = new Map<string, Change>([
        ['A0', { ...first, version, deleted: false }],
      ]);
      const history: Change[] = [];
      const change = () => {
        const [shop, id] = [oneOf(['A', 'B']), 1 + upTo(6)];
        const known = items.get(shop + id);
        const item = {
          shop,
          id,
          name: oneOf(NAMES),
          price: oneOf(PRICES),
          paid: random() < 0.5,
          version: ++version,
          // One that is gone may come back.
          deleted: known !== undefined && !known.deleted && random() < 0.4,
        };
        items.set(shop + id, item);
        history.push(item);
      };
      const whole = () =>
        [...items.values()]
          .filter(({ deleted }) => !deleted)
          .sort((a, b) => a.shop.localeCompare(b.shop) || a.id - b.id);
      const shown = () => whole().map(({ deleted: _, ...item }) => item);
      const toFile = (rows: readonly Change[]) => {
        if (format === 'csv') return toCsv(rows);
        // Some servers leave out what is null.
        const sparse = random() < 0.5;
        return json(
          rows.map((row) =>
            Object.fromEntries(
              Object.entries(row).filter(([, it]) => !sparse || it !== null),
            ),
          ),
        );
      };

      for (let i = 0; i < 5; i++) change();
      const { duckdb, rows, load, runs } = setup([() => toFile(whole())], [], {
        key: ['shop', 'id'],
        deleted: 'deleted',
        changes: (since) => {
          // Each change by itself, or only how the rows are now. With the last one again, or not.
          const from = Number(since) + upTo(2);
          const all = random() < 0.5 ? history : [...items.values()];
          const missing = all.filter(({ version }) => version >= from);
          const order = missing.map((item) => ({ item, at: random() }));
          order.sort((a, b) => a.at - b.at);
          return async () => toFile(order.map(({ item }) => item));
        },
      });
      const columns = '* EXCLUDE (deleted)';
      await expect(rows(columns, 'shop, id')).resolves.toEqual(shown());

      let full = 0;
      for (let step = 1; step <= 40; step++) {
        const before = JSON.stringify(shown());
        const runsBefore = runs();
        for (let i = upTo(5); i > 0; i--) change();
        const all = random() < 0.1;
        if (all) full++;
        await duckdb.refresh('orders', { full: all });

        const now = await rows(columns, 'shop, id');
        expect(now, `after step ${step}`).toEqual(shown());
        if (JSON.stringify(shown()) !== before)
          expect(runs(), `after step ${step}`).toBe(runsBefore + 1);
      }
      // Beside the first load, only what does not fit the types has the whole table load.
      if (price === 0.5) expect(load).toHaveBeenCalledTimes(1 + full);
    });
  });

  describe('goes on from', () => {
    it.each([
      [
        'a time with Z',
        json([{ id: 1, version: '2026-12-23T10:00:00Z' }]),
        '2026-12-23T10:00:00.000000Z',
      ],
      [
        'the latest time, whatever its offset',
        json([
          { id: 1, version: '2026-12-23T12:00:00.123456+02:00' },
          { id: 2, version: '2026-12-23T10:59:00.5+01:00' },
        ]),
        '2026-12-23T10:00:00.123456Z',
      ],
      [
        'a time in a CSV file',
        csv('id,version', '1,2026-12-23 10:00:00.25', '2,2026-12-22 10:00:00'),
        '2026-12-23T10:00:00.250000Z',
      ],
      [
        'a time with an offset in a CSV file',
        csv('id,version', '1,2026-12-23T12:00:00+02:00'),
        '2026-12-23T10:00:00.000000Z',
      ],
      ['a day', json([{ id: 1, version: '2026-12-23' }]), '2026-12-23'],
      [
        'the highest number, not the longest text',
        json([
          { id: 1, version: 9 },
          { id: 2, version: 10 },
        ]),
        '10',
      ],
      [
        'a number beyond what JavaScript can hold',
        file('[{"id":1,"version":9007199254740993}]', 'json'),
        '9007199254740993',
      ],
      [
        'a text',
        json([
          { id: 1, version: 'v0a' },
          { id: 2, version: 'v0b' },
        ]),
        'v0b',
      ],
      [
        'the rows that have a version',
        json([
          { id: 1, version: 5 },
          { id: 2, version: null },
        ]),
        '5',
      ],
    ])('%s', async (_, whole, since) => {
      const { refresh, asked } = setup([() => whole], [() => json([])]);
      await refresh();
      expect(asked).toEqual([since]);
    });

    it('a deleted row of the whole table, which it leaves out', async () => {
      const { refresh, rows, asked } = setup(
        [
          () =>
            json([
              { id: 1, version: 1, deleted_at: null },
              { id: 2, version: 9, deleted_at: '2026-12-23T10:00:00Z' },
            ]),
        ],
        [() => json([{ id: 1, version: 10 }])],
        { deleted: 'deleted_at' },
      );
      await expect(rows('id')).resolves.toEqual([{ id: 1 }]);
      await refresh();
      await expect(rows('id, version')).resolves.toEqual([
        { id: 1, version: 10 },
      ]);
      expect(asked).toEqual(['9']);
    });

    it('the version before, when the changes have none', async () => {
      const { refresh, rows, asked } = setup(
        [() => json(ORDERS)],
        [
          () => json([{ id: 1, status: 'lost', version: null }]),
          () => json([]),
        ],
      );
      await refresh();
      await refresh();
      await expect(rows('status')).resolves.toContainEqual({ status: 'lost' });
      expect(asked).toEqual(['30', '30']);
    });
  });

  describe('when nothing changed', () => {
    it.each([
      ['an empty array', () => json([])],
      ['an empty response', () => file('', 'json')],
      ['a CSV file with only names', () => csv('id,status,version,deleted')],
      ['rows that are as they were', () => json(ORDERS.slice(1))],
      [
        'the deletion of a row that is not there',
        () => json([{ id: 9, status: 'open', version: 30, deleted: true }]),
      ],
    ])('leaves the table and its views alone, for %s', async (_, changes) => {
      const { refresh, rows, runs, asked, load, calls } = setup(
        [() => json(ORDERS)],
        [changes, () => json([])],
        { deleted: 'deleted' },
      );
      await refresh();
      await refresh();

      await expect(rows()).resolves.toEqual(ORDERS);
      expect(runs()).toBe(0);
      expect(asked).toEqual(['30', '30']);
      expect(load).toHaveBeenCalledTimes(1);
      expect(calls.files.size).toBe(0);
    });
  });

  describe('tells the rows apart', () => {
    it('by several columns', async () => {
      const { refresh, rows } = setup(
        [
          () =>
            json([
              { shop: 'a', number: 1, total: 5, version: 1 },
              { shop: 'b', number: 1, total: 6, version: 2 },
            ]),
        ],
        [
          () =>
            json([
              { shop: 'b', number: 1, total: 7, version: 3 },
              { shop: 'b', number: 2, total: 8, version: 4 },
            ]),
        ],
        { key: ['shop', 'number'] },
      );
      await refresh();
      await expect(
        rows('shop, number, total', 'shop, number'),
      ).resolves.toEqual([
        { shop: 'a', number: 1, total: 5 },
        { shop: 'b', number: 1, total: 7 },
        { shop: 'b', number: 2, total: 8 },
      ]);
    });

    it('by names in any case, with any letters', async () => {
      const { refresh, rows, asked, load } = setup(
        [
          () =>
            json([
              { 'Order "No"': 1, Żuraw: 'x', Changed: 1, 'is it gone': 0 },
            ]),
        ],
        [
          () =>
            json([
              { 'order "no"': 1, Żuraw: 'y', changed: 2, 'IS IT GONE': 0 },
              { 'order "no"': 2, Żuraw: 'z', changed: 3, 'IS IT GONE': 1 },
            ]),
        ],
        { key: 'ORDER "NO"', version: 'CHANGED', deleted: 'Is It Gone' },
      );
      await refresh();
      await expect(rows('*', '1')).resolves.toEqual([
        { 'Order "No"': 1, Żuraw: 'y', Changed: 2, 'is it gone': 0 },
      ]);
      expect(asked).toEqual(['1']);
      expect(load).toHaveBeenCalledTimes(1);
    });

    it('and takes the last of several changes of one', async () => {
      const { refresh, rows, asked } = setup(
        [() => json(ORDERS)],
        [
          () =>
            json([
              { id: 1, status: 'third', version: 33 },
              { id: 1, status: 'first', version: 31 },
              { id: 1, status: 'none', version: null },
              // With the same version, the one that comes last.
              { id: 2, status: 'old', version: 32 },
              { id: 2, status: 'new', version: 32 },
              { id: 3, status: 'back', version: 35, deleted: false },
              { id: 3, status: 'gone', version: 34, deleted: true },
              { id: 4, status: 'here', version: 36, deleted: false },
              { id: 4, status: 'gone', version: 37, deleted: true },
            ]),
          () => json([]),
        ],
        { deleted: 'deleted' },
      );
      await refresh();
      await refresh();
      await expect(rows('id, status')).resolves.toEqual([
        { id: 1, status: 'third' },
        { id: 2, status: 'new' },
        { id: 3, status: 'back' },
      ]);
      expect(asked).toEqual(['30', '37']);
    });

    it('in a table that has nothing but them', async () => {
      const { refresh, rows } = setup(
        [() => json([{ id: 1 }, { id: 2 }])],
        [() => json([{ id: 2 }, { id: 3 }])],
        { version: 'id' },
      );
      await refresh();
      await expect(rows()).resolves.toEqual([{ id: 1 }, { id: 2 }, { id: 3 }]);
    });

    it('in a table with a primary key and an index', async () => {
      const { refresh, rows } = setup(
        [() => json(ORDERS)],
        [
          () =>
            json([
              { id: 1, status: 'paid', version: 31 },
              { id: 2, status: 'paid', version: 32, deleted: true },
              { id: 4, status: 'open', version: 33 },
            ]),
        ],
        { deleted: 'deleted' },
        {
          init: async ({ connection }) => {
            await connection.query('ALTER TABLE orders ADD PRIMARY KEY (id)');
            await connection.query('CREATE INDEX by_status ON orders (status)');
          },
        },
      );
      await refresh();
      await expect(rows('id, status')).resolves.toEqual([
        { id: 1, status: 'paid' },
        { id: 3, status: 'paid' },
        { id: 4, status: 'open' },
      ]);
    });
  });

  describe('takes a row for deleted', () => {
    it.each([
      ['true', true, true],
      ['false', false, false],
      ['1', 1, true],
      ['0', 0, false],
      ['0.5', 0.5, true],
      ['a time', '2026-12-23T10:00:00Z', true],
      ['a text', 'yes', true],
      ['an empty text', '', false],
      ['nothing', undefined, false],
      ['null', null, false],
    ])('for %s', async (_, mark, isGone) => {
      const change = { id: 1, status: 'x', version: 31, mark };
      const { refresh, rows } = setup(
        [() => json(ORDERS)],
        [() => json([change])],
        { deleted: 'mark' },
      );
      await refresh();
      await expect(rows('id', 'id LIMIT 1')).resolves.toEqual([
        { id: isGone ? 2 : 1 },
      ]);
    });

    it('in a CSV file, where numbers may come as 0.0 and 1.0', async () => {
      const { refresh, rows } = setup(
        [() => csv('id,version,gone', '1,1,0.0', '2,2,1.0', '3,3,')],
        [() => csv('id,version,gone', '1,4,1.0', '4,5,0.0')],
        { deleted: 'gone' },
      );
      await expect(rows('id')).resolves.toEqual([{ id: 1 }, { id: 3 }]);
      await refresh();
      await expect(rows('id')).resolves.toEqual([{ id: 3 }, { id: 4 }]);
    });
  });

  describe('keeps the types of the table', () => {
    it('and text as it is written, also when all of it looks like something else', async () => {
      const { refresh, rows, load } = setup(
        [
          () =>
            csv('id,zip,note,version', '1,00-950,x,1', '2,31-007,2026-12-23,2'),
        ],
        [() => csv('id,zip,note,version', '1,00950,2026-12-24,3', '3,007,,4')],
      );
      await refresh();
      await expect(rows()).resolves.toEqual([
        { id: 1, zip: '00950', note: '2026-12-24', version: 3 },
        { id: 2, zip: '31-007', note: '2026-12-23', version: 2 },
        { id: 3, zip: '007', note: null, version: 4 },
      ]);
      expect(load).toHaveBeenCalledTimes(1);
    });

    it('and text in JSON that all looks like times', async () => {
      const { refresh, rows, load } = setup(
        [() => json([{ id: 1, note: 'call at noon', version: 1 }])],
        [
          () =>
            json([
              { id: 1, note: '2026-12-23T10:00:00Z', version: 2 },
              { id: 2, note: null, version: 3 },
            ]),
        ],
      );
      await refresh();
      await expect(rows()).resolves.toEqual([
        { id: 1, note: '2026-12-23T10:00:00Z', version: 2 },
        { id: 2, note: null, version: 3 },
      ]);
      expect(load).toHaveBeenCalledTimes(1);
    });

    it.each<[string, unknown, unknown, string]>([
      ['a whole number for one with decimals', 7.25, 8, 'DOUBLE'],
      ['null for a number', 7, null, 'BIGINT'],
      ['a day for a time', '2026-12-23T10:00:00', '2026-12-24', 'TIMESTAMP'],
      ['an empty list', [1, 2], [], 'BIGINT[]'],
      [
        'an object without a part',
        { a: 1, b: 'x' },
        { a: 2 },
        'STRUCT(a BIGINT, b VARCHAR)',
      ],
    ])('with %s', async (_, before, after, type) => {
      const { refresh, duckdb, load } = setup(
        [() => json([{ id: 1, value: before, version: 1 }])],
        [() => json([{ id: 1, value: after, version: 2 }])],
      );
      await refresh();
      const [row] = await duckdb.query(
        sql`SELECT typeof(value) AS type, version FROM orders`,
      );
      expect(row).toEqual({ type, version: 2 });
      expect(load).toHaveBeenCalledTimes(1);
    });
  });

  describe('loads the whole table', () => {
    const CHANGED = [{ id: 1, value: 'whole', version: 9 }];

    it.each<[string, unknown, unknown]>([
      ['decimals in a column of whole numbers', 7, 7.5],
      ['text in a column of numbers', 7, 'seven'],
      ['a time in a column of days', '2026-12-23', '2026-12-23T10:00:00'],
      ['a value in a column that had none', null, 7],
      ['a list in a column of numbers', 7, [7]],
      ['a new part of an object', { a: 1 }, { a: 1, b: 2 }],
    ])('for %s, and goes on from there', async (_, before, after) => {
      const { refresh, rows, asked, load, runs, calls } = setup(
        [
          () => json([{ id: 1, value: before, version: 1 }]),
          () => json(CHANGED),
        ],
        [
          () => json([{ id: 1, value: after, version: 2 }]),
          () => json([{ id: 2, value: 'next', version: 10 }]),
        ],
      );
      await refresh();
      await expect(rows()).resolves.toEqual(CHANGED);
      expect(load).toHaveBeenCalledTimes(2);
      expect(runs()).toBe(1);

      await refresh();
      await expect(rows('id')).resolves.toEqual([{ id: 1 }, { id: 2 }]);
      expect(asked).toEqual(['1', '9']);
      expect(calls.files.size).toBe(0);
    });

    it('when a CSV file with changes has not all of its columns', async () => {
      const { refresh, rows, load } = setup(
        [
          () => csv('id,status,version', '1,open,1'),
          () => csv('id,version', '1,2'),
        ],
        [() => csv('id,version', '1,2')],
      );
      await refresh();
      await expect(rows()).resolves.toEqual([{ id: 1, version: 2 }]);
      expect(load).toHaveBeenCalledTimes(2);
    });

    it('when it knows no version, as after a table without rows', async () => {
      const { refresh, rows, asked, load } = setup(
        [() => json([]), () => json(ORDERS)],
        [() => json([])],
      );
      await refresh();
      await expect(rows()).resolves.toEqual(ORDERS);
      expect(asked).toEqual([]);
      expect(load).toHaveBeenCalledTimes(2);

      await refresh();
      expect(asked).toEqual(['30']);
    });

    it('when the server has no rows any more, which keeps the columns', async () => {
      const { duckdb, rows, refresh, asked } = setup([
        () => json(ORDERS),
        () => json([]),
        () => json(ORDERS.slice(0, 1)),
      ]);
      await duckdb.database();
      await duckdb.refresh('orders', { full: true });
      await expect(
        rows('count(*) AS n, count(status) AS m', '1'),
      ).resolves.toEqual([{ n: 0, m: 0 }]);
      await refresh();
      await expect(rows()).resolves.toEqual(ORDERS.slice(0, 1));
      expect(asked).toEqual([]);
    });

    it('with { full: true }, for columns that changes only leave out', async () => {
      const { duckdb, rows, refresh, asked, load } = setup(
        [
          () => json([{ id: 1, version: 1 }]),
          () => json([{ id: 1, version: 2, tip: 5 }]),
        ],
        [
          () => json([{ id: 1, version: 2, tip: 5 }]),
          () => json([{ id: 1, version: 3, tip: 6 }]),
        ],
      );
      await refresh();
      await expect(rows()).resolves.toEqual([{ id: 1, version: 2 }]);
      expect(load).toHaveBeenCalledTimes(1);

      await duckdb.refresh('orders', { full: true });
      await expect(rows()).resolves.toEqual([{ id: 1, version: 2, tip: 5 }]);
      await refresh();
      await expect(rows()).resolves.toEqual([{ id: 1, version: 3, tip: 6 }]);
      expect(asked).toEqual(['1', '2']);
      expect(load).toHaveBeenCalledTimes(2);
    });

    it('when the app changed it, so that it has no version', async () => {
      const { duckdb, refresh, rows, load } = setup(
        [() => json(ORDERS)],
        [() => json([{ id: 1, status: 'paid', version: 31 }])],
      );
      await duckdb.query(sql`ALTER TABLE orders DROP version`);
      await refresh();
      await expect(rows()).resolves.toEqual(ORDERS);
      expect(load).toHaveBeenCalledTimes(2);
    });
  });

  it('puts null where a row in JSON leaves a column out', async () => {
    const { refresh, rows } = setup(
      [() => json(ORDERS)],
      [() => json([{ id: 1, version: 31 }])],
    );
    await refresh();
    await expect(rows('*', 'id LIMIT 1')).resolves.toEqual([
      { id: 1, status: null, version: 31 },
    ]);
  });

  it('lets the server win over what people changed, and leaves their other rows', async () => {
    const { duckdb, refresh, rows } = setup(
      [() => json(ORDERS)],
      [() => json([{ id: 1, status: 'server', version: 31 }])],
    );
    await duckdb.query(sql`UPDATE orders SET status = 'mine' WHERE id < 3`);
    await duckdb.query(sql`INSERT INTO orders VALUES (9, 'mine', NULL)`);
    await refresh();
    await expect(rows('id, status')).resolves.toEqual([
      { id: 1, status: 'server' },
      { id: 2, status: 'mine' },
      { id: 3, status: 'paid' },
      { id: 9, status: 'mine' },
    ]);
  });

  it('merges into the table that it loaded, also after a USE', async () => {
    const { duckdb, refresh } = setup(
      [() => json(ORDERS)],
      [() => json([{ id: 1, status: 'paid', version: 31 }])],
    );
    await duckdb.query(sql`CREATE SCHEMA IF NOT EXISTS elsewhere`);
    await duckdb.query(sql`USE elsewhere`);
    await duckdb.query(sql`CREATE OR REPLACE TABLE orders (id INTEGER)`);
    await refresh();
    await duckdb.query(sql`USE main`);
    await expect(
      duckdb.query(
        sql`SELECT (SELECT count(*) FROM elsewhere.orders) AS there, (SELECT status FROM main.orders WHERE id = 1) AS here`,
      ),
    ).resolves.toEqual([{ there: 0, here: 'paid' }]);
  });

  describe('rejects, and keeps the rows that it has', () => {
    it.each<[string, () => Answer, RegExp]>([
      [
        'when the changes lack the key',
        () => json([{ status: 'x', version: 31 }]),
        /The table "orders" did not refresh: the changes have no column "id", which `incremental` names, only status, version\.$/,
      ],
      [
        'when the changes lack the version',
        () => json([{ id: 1, status: 'x' }]),
        /no column "version", which `incremental` names, only id, status\.$/,
      ],
      [
        'when a change has no key',
        () =>
          json([
            { id: null, status: 'x', version: 31 },
            { id: 1, status: 'x', version: 32 },
          ]),
        /some of the changes have no "id"\.$/,
      ],
      [
        'for a CSV file without the mark of deleted rows',
        () => csv('id,status,version', '1,x,31'),
        /no column "deleted"/,
      ],
      [
        'when the server fails',
        () => Promise.reject(new Error('503')),
        /: 503$/,
      ],
      [
        'for a file that DuckDB cannot read',
        () => file('[{"id": 1,', 'json'),
        /did not refresh: /,
      ],
    ])('%s', async (_, changes, message) => {
      const { refresh, rows, runs, asked, calls, duckdb } = setup(
        [() => json(ORDERS)],
        [changes, () => json([{ id: 1, status: 'paid', version: 31 }])],
        { deleted: 'deleted' },
      );
      const error = await caught(refresh());
      expect(error).toMatchObject({
        code: 'refresh-failed',
        message: expect.stringMatching(message),
      });
      expect(error.cause).toBeInstanceOf(Error);
      await expect(rows()).resolves.toEqual(ORDERS);
      expect(runs()).toBe(0);
      expect(calls.files.size).toBe(0);
      expect(duckdb.status()).toBe('ready');

      // From the same version, as nothing came of the first.
      await refresh();
      expect(asked).toEqual(['30', '30']);
      await expect(rows('status', 'id LIMIT 1')).resolves.toEqual([
        { status: 'paid' },
      ]);
    });

    it('when changes() throws', async () => {
      const cause = new Error('no server');
      const { refresh } = setup([() => json(ORDERS)], [], {
        changes: () => {
          throw cause;
        },
      });
      expect(await caught(refresh())).toMatchObject({
        code: 'refresh-failed',
        message: expect.stringMatching(/did not refresh: no server$/),
        cause,
      });
    });

    it('leaves nothing behind in the database', async () => {
      const { refresh, duckdb } = setup(
        [() => json(ORDERS)],
        [
          () => json([{ id: null, status: 'x', version: 31 }]),
          () => json([{ id: 1, status: 'x', version: 31 }]),
        ],
      );
      await caught(refresh());
      await refresh();
      await expect(
        duckdb.query(
          sql`SELECT table_name FROM duckdb_tables() WHERE table_name LIKE 'ngx%' OR schema_name LIKE 'ngx%'`,
        ),
      ).resolves.toEqual([]);
    });
  });

  it.each([
    [{}, 'version', /no column "version"/],
    [{ key: ['id', 'shop'] }, 'id', /no column "shop"/],
  ])(
    'fails to start when the whole table lacks a column of %j',
    async (how, column, message) => {
      const { duckdb, rows } = setup(
        [
          () =>
            json(
              [{ id: 1, [column]: 1 }].map(({ id }) => ({
                id,
                status: 'open',
              })),
            ),
        ],
        [],
        how,
      );
      const error = await caught(rows());
      expect(error).toMatchObject({
        name: 'DuckDBStartError',
        code: 'start-failed',
        message: expect.stringMatching(message),
      });
      expect(error.message).toContain('The table "orders" did not load: ');
      expect(duckdb.status()).toBe('error');
    },
  );

  describe('while another refresh is under way', () => {
    /** An answer that the test gives later. */
    function later() {
      let answer!: (file: DuckDBTableFile) => void;
      let fail!: (error: unknown) => void;
      let sent!: () => void;
      const asked = new Promise<void>((resolve) => (sent = resolve));
      const promise = new Promise<DuckDBTableFile>((resolve, reject) => {
        answer = resolve;
        fail = reject;
      });
      const get = () => {
        sent();
        return promise;
      };
      return { get, asked, answer, fail };
    }

    it('drops the changes that come after newer ones', async () => {
      const slow = later();
      const { refresh, rows, asked, runs } = setup(
        [() => json(ORDERS)],
        [
          slow.get,
          () => json([{ id: 1, status: 'new', version: 32 }]),
          () => json([]),
        ],
      );
      const first = refresh();
      await slow.asked;
      await refresh();
      slow.answer(json([{ id: 1, status: 'old', version: 31 }]));
      await first;

      await expect(rows('status', 'id LIMIT 1')).resolves.toEqual([
        { status: 'new' },
      ]);
      expect(runs()).toBe(1);
      await refresh();
      expect(asked).toEqual(['30', '30', '32']);
    });

    it('keeps the newer since cursor when a later overlapping refresh returns empty changes', async () => {
      const firstFile = later();
      const slow = later();
      const { refresh, asked } = setup(
        [() => json(ORDERS)],
        [firstFile.get, slow.get, () => json([])],
      );
      const first = refresh();
      await firstFile.asked;
      const second = refresh();
      await slow.asked;
      firstFile.answer(json([{ id: 1, status: 'new', version: 31 }]));
      await first;
      slow.answer(json([]));
      await second;
      await refresh();
      expect(asked).toEqual(['30', '30', '31']);
    });

    it('waits for the whole table, and goes on from its version', async () => {
      const slow = later();
      const { duckdb, refresh, rows, asked } = setup(
        [() => json(ORDERS), slow.get],
        [() => json([{ id: 1, status: 'new', version: 51 }])],
      );
      await rows();
      const whole = duckdb.refresh('orders', { full: true });
      await slow.asked;
      const changes = refresh();
      await rows();
      expect(asked).toEqual([]);

      slow.answer(json([{ id: 1, status: 'whole', version: 50 }]));
      await Promise.all([whole, changes]);
      expect(asked).toEqual(['50']);
      await expect(rows()).resolves.toEqual([
        { id: 1, status: 'new', version: 51 },
      ]);
    });

    it('goes on from the version that it had, when the whole table fails to load', async () => {
      const slow = later();
      const { duckdb, refresh, rows, asked } = setup(
        [() => json(ORDERS), slow.get],
        [() => json([{ id: 1, status: 'new', version: 31 }])],
      );
      await rows();
      const whole = caught(duckdb.refresh('orders', { full: true }));
      await slow.asked;
      const changes = refresh();
      slow.fail(new Error('503'));

      expect(await whole).toMatchObject({ code: 'refresh-failed' });
      await changes;
      expect(asked).toEqual(['30']);
      await expect(rows('status', 'id LIMIT 1')).resolves.toEqual([
        { status: 'new' },
      ]);
    });

    it('answers queries on the rows that are there', async () => {
      const slow = later();
      const { refresh, rows } = setup([() => json(ORDERS)], [slow.get]);
      const refreshed = refresh();
      await slow.asked;
      await expect(rows()).resolves.toEqual(ORDERS);
      slow.answer(json([{ id: 1, status: 'new', version: 31 }]));
      await refreshed;
      await expect(rows('status', 'id LIMIT 1')).resolves.toEqual([
        { status: 'new' },
      ]);
    });
  });

  it('starts from the whole table again after the worker failed', async () => {
    const engines = [nodeDuckDB(blocking), nodeDuckDB(blocking)];
    const worker = new AbortController();
    WORKER_FAILURES.set(engines[0].db, worker);
    const { refresh, rows, asked, load } = setup(
      [() => json(ORDERS), () => json([{ id: 1, status: 'x', version: 70 }])],
      [
        () => json([{ id: 1, status: 'paid', version: 31 }]),
        () => json([{ id: 1, status: 'y', version: 71 }]),
      ],
      {},
      {
        instantiate: async () =>
          (engines.shift() ?? expect.unreachable('No more engines.')).db,
      },
    );
    await refresh();
    worker.abort(new DuckkitError('worker-failed', 'out of memory'));

    await refresh();
    await expect(rows()).resolves.toEqual([
      { id: 1, status: 'y', version: 71 },
    ]);
    expect(asked).toEqual(['30', '70']);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('rejects once the injector is destroyed, and asks no more', async () => {
    let signal: AbortSignal | undefined;
    const { refresh, rows, child } = setup([() => json(ORDERS)], [], {
      changes: () => (context) => {
        ({ signal } = context);
        return new Promise(() => undefined);
      },
    });
    await rows();
    const refreshed = caught(refresh());
    await vi.waitFor(() => expect(signal).toBeDefined());
    child.destroy();
    expect(await refreshed).toMatchObject({ code: 'destroyed' });
    expect(signal?.aborted).toBe(true);
  });
});
