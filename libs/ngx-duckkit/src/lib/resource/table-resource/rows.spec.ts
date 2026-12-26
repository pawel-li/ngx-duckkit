import {
  ApplicationRef,
  EnvironmentInjector,
  PLATFORM_ID,
  Resource,
  createEnvironmentInjector,
  resource,
  signal,
} from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  nodeDuckDB,
  startBlockingDuckDB,
  workerFailure,
} from '../../../testing/node-duckdb';
import { DUCKKIT_ERROR_CODE } from '../../core/errors/constants';
import { DuckkitError } from '../../core/errors/errors';
import { sql } from '../../core/sql/sql';
import { DuckDB, provideDuckDB } from '../../database/duckdb/duckdb';
import { SqlQueryError } from '../../database/errors/errors';
import { QueryLogEntry } from '../../database/log/types';
import { sqlResource } from '../sql-resource/sql-resource';
import { tableResource } from './table-resource';
import { TableResourceOptions, TableResourceSource } from './types';

interface Order {
  id: number;
  item: string;
}

const ducks: readonly Order[] = [
  { id: 1, item: 'Teal' },
  { id: 2, item: 'Smew' },
];
const geese: readonly Order[] = [{ id: 3, item: 'Brant' }];

const settle = () => TestBed.inject(ApplicationRef).whenStable();

describe('tableResource, of rows that the app has', () => {
  let blocking: Awaited<ReturnType<typeof startBlockingDuckDB>>;
  /** Each start of DuckDB, the last one at the end. */
  let starts: ReturnType<typeof start>[];
  /** Which statements DuckDB gets only once the test calls `goOn`. */
  let hold: RegExp | undefined;
  let goOn: (() => void) | undefined;
  let log: QueryLogEntry[];

  beforeAll(async () => {
    blocking = await startBlockingDuckDB();
  });

  function start() {
    const { db, calls } = nodeDuckDB(blocking);
    const failure = workerFailure(db);
    const connect = db.connect;
    db.connect = async () => {
      const connection = await connect();
      const { query } = connection;
      connection.query = async (text: string) => {
        if (hold?.test(text)) await new Promise<void>((done) => (goOn = done));
        return query(text) as never;
      };
      return connection;
    };
    return { db, calls, failure };
  }

  beforeEach(() => {
    starts = [];
    log = [];
    hold = undefined;
    goOn = undefined;
    TestBed.configureTestingModule({
      providers: [
        provideDuckDB({
          instantiate: async () => {
            starts.push(start());
            return starts[starts.length - 1].db;
          },
          log: (entry) => log.push(entry),
        }),
      ],
    });
  });

  const create = (
    source: TableResourceSource,
    options: TableResourceOptions = {},
  ) => {
    const injector = createEnvironmentInjector(
      [],
      TestBed.inject(EnvironmentInjector),
    );
    const table = tableResource(source, { ...options, injector });
    const rows = sqlResource(({ sql, chain }) => sql`FROM ${chain(table)}`, {
      injector,
    });
    const types = sqlResource<{ name: string; type: string }>(
      ({ sql, chain }) =>
        sql`SELECT column_name AS name, column_type AS type FROM (DESCRIBE ${chain(table)})`,
      { injector },
    );
    return { injector, table, rows, types };
  };

  /** The types of the columns of a table, and its rows. */
  const tableOf = async (
    data: readonly object[],
    types?: TableResourceOptions['types'],
  ) => {
    const made = create(() => data, { types });
    await settle();
    const error = made.table.error();
    if (error) throw error;
    const result = {
      types: Object.fromEntries(
        (made.types.value() ?? []).map(({ name, type }) => [name, type]),
      ),
      rows: made.rows.value(),
    };
    made.injector.destroy();
    return result;
  };

  const creates = (at = 0) =>
    starts[at].calls.queries.filter((text) => text.startsWith('CREATE TEMP'));
  const left = async () => {
    const tables = await TestBed.inject(DuckDB).query(
      sql`SELECT table_name FROM duckdb_tables() WHERE temporary`,
    );
    return { tables: tables.length, files: starts[0].calls.files.size };
  };

  it('has them for as long as the component lives, without an extension', async () => {
    const { injector, table, rows } = create(() => ducks, {
      debugName: 'ducks',
    });
    await settle();
    expect(rows.value()).toEqual(ducks);
    expect(await left()).toEqual({ tables: 1, files: 0 });
    const extensions = await TestBed.inject(DuckDB).query(
      sql`SELECT extension_name AS name FROM duckdb_extensions()
          WHERE loaded AND extension_name IN ('json', 'parquet', 'icu')`,
    );
    expect(extensions).toEqual([]);
    // Without the rows, which may be personal data.
    expect(log[0]).toMatchObject({ debugName: 'ducks', error: undefined });
    expect(log[0].query).toMatchObject({
      text: `FROM ${table.value()?.text}`,
      params: [],
    });

    injector.destroy();
    expect(await left()).toEqual({ tables: 0, files: 0 });
  });

  it('follows a signal, whose rows it replaces', async () => {
    const orders = signal<readonly Order[] | undefined>(undefined);
    const { table, rows } = create(() => orders());
    await settle();
    expect(table.status()).toBe('idle');
    expect(starts).toHaveLength(0);
    orders.set(ducks);
    await settle();
    expect(rows.value()).toEqual(ducks);
    orders.set(geese);
    await settle();
    expect(rows.value()).toEqual(geese);
    expect(await left()).toEqual({ tables: 1, files: 0 });
  });

  it('can be copied to a table with a name, which the queries on that follow', async () => {
    const orders = signal(ducks);
    const { table } = create(() => orders());
    const duckdb = TestBed.inject(DuckDB);
    const copy = async () => {
      await settle();
      await duckdb.exec(
        sql`CREATE OR REPLACE TABLE birds AS FROM ${table.value() ?? sql``}`,
        { changes: ['birds'] },
      );
    };
    await copy();
    const birds = TestBed.runInInjectionContext(() =>
      sqlResource<Order>(({ sql, table }) => sql`FROM ${table('birds')}`),
    );
    await settle();
    expect(birds.value()).toEqual(ducks);
    orders.set(geese);
    await copy();
    await settle();
    expect(birds.value()).toEqual(geese);
    await duckdb.exec(sql`DROP TABLE birds`);
  });

  it('waits for another resource, and has its error', async () => {
    const answer = signal('ok');
    const loaded: Resource<Order[] | undefined> = TestBed.runInInjectionContext(
      () =>
        resource({
          params: () => answer(),
          loader: async ({ params }) => {
            if (params !== 'ok') throw new Error(params);
            return [...ducks];
          },
        }),
    );
    const { table, rows } = create(({ chain }) => chain(loaded));
    await settle();
    expect(rows.value()).toEqual(ducks);
    answer.set('offline');
    await settle();
    expect(rows.status()).toBe('error');
    expect(table.error()).toMatchObject({ name: 'ResourceDependencyError' });
  });

  it('writes a burst of changes once', async () => {
    const orders = signal(ducks);
    const { rows } = create(() => orders());
    for (let i = 0; i < 5; i++) orders.set([...ducks]);
    orders.set(geese);
    await settle();
    expect(rows.value()).toEqual(geese);
    expect(creates()).toHaveLength(1);
  });

  it('leaves out those that were replaced while DuckDB was busy, and no query sees another', async () => {
    const orders = signal(ducks);
    const { rows } = create(() => orders());
    const seen: unknown[] = [];
    hold = /^CREATE TEMP/;
    TestBed.tick();
    await vi.waitUntil(() => goOn);
    hold = undefined;
    const writes = vi.spyOn(TextEncoder.prototype, 'encode');
    for (let i = 10; i < 15; i++) {
      orders.set([{ id: i, item: 'Eider' }]);
      TestBed.tick();
      if (rows.hasValue()) seen.push(rows.value());
      await new Promise((resolve) => setTimeout(resolve, 1));
    }
    // Nor were they written as text for nothing.
    expect(writes).not.toHaveBeenCalled();
    writes.mockRestore();
    goOn?.();
    await settle();
    expect(seen).toEqual([]);
    expect(rows.value()).toEqual([{ id: 14, item: 'Eider' }]);
    expect(creates()).toHaveLength(2);
    expect(await left()).toEqual({ tables: 1, files: 0 });
  });

  it('makes the table again once DuckDB has started again', async () => {
    const { rows } = create(() => ducks);
    await settle();
    starts[0].failure.abort(
      new DuckkitError(DUCKKIT_ERROR_CODE.WORKER_FAILED, 'It crashed.'),
    );
    await settle();
    await TestBed.inject(DuckDB).query(sql`SELECT 1 AS one`);
    await settle();
    expect(starts).toHaveLength(2);
    expect(creates(1)).toHaveLength(1);
    expect(rows.value()).toEqual(ducks);
  });

  it('stays idle on the server', async () => {
    TestBed.overrideProvider(PLATFORM_ID, { useValue: 'server' });
    const { table } = create(() => ducks);
    await settle();
    expect(table.status()).toBe('idle');
    expect(starts).toHaveLength(0);
  });

  describe('the types', () => {
    it('come from the values of all rows', async () => {
      const day = new Date('2026-03-01T10:20:30.456Z');
      const result = await tableOf([
        {
          whole: 1,
          mixed: 1,
          text: null,
          flag: true,
          day,
          big: 1n,
          none: null,
        },
        { whole: -2, mixed: 2.5, text: 'a', flag: false, day: null, big: 2 },
        { whole: null, mixed: null, later: 'x' },
      ]);
      expect(result.types).toEqual({
        whole: 'BIGINT',
        mixed: 'DOUBLE',
        text: 'VARCHAR',
        flag: 'BOOLEAN',
        day: 'TIMESTAMP',
        big: 'BIGINT',
        none: 'VARCHAR',
        later: 'VARCHAR',
      });
      expect(result.rows?.slice(0, 2)).toEqual([
        {
          ...{ whole: 1, mixed: 1, text: null, flag: true, big: 1 },
          ...{ day: day.getTime(), none: null, later: null },
        },
        {
          ...{ whole: -2, mixed: 2.5, text: 'a', flag: false, big: 2 },
          ...{ day: null, none: null, later: null },
        },
      ]);
    });

    it('have room for a bigint of up to 128 bits', async () => {
      const huge = [2n ** 127n - 1n, -(2n ** 127n), 1];
      const { table } = create(() => huge.map((n) => ({ n })));
      await settle();
      const rows = await TestBed.inject(DuckDB).query(
        sql`SELECT n::VARCHAR AS n, typeof(n) AS type FROM ${table.value() ?? sql``}`,
      );
      expect(rows).toEqual(
        huge.map((n) => ({ n: String(n), type: 'HUGEINT' })),
      );
    });

    it('keep each number as it is', async () => {
      const numbers = [
        ...[0.1, 1e-7, 5e-324, 1.7976931348623157e308, 2 ** 53, 1e21],
        ...[Infinity, -Infinity, -7.25, 0.1 + 0.2],
      ];
      const { types, rows } = await tableOf(numbers.map((n) => ({ n })));
      expect(types).toEqual({ n: 'DOUBLE' });
      expect(rows?.map(({ n }) => n)).toEqual(numbers);
      expect(await tableOf([{ n: NaN }])).toEqual({
        types: { n: 'DOUBLE' },
        rows: [{ n: null }],
      });
    });

    it('keep each date as it is', async () => {
      const dates = [
        ...['1969-12-31T23:59:59.999Z', '0044-03-15T00:00:00.000Z'],
        ...['-000043-03-15T00:00:00.000Z', '+012026-01-02T00:00:00.000Z'],
      ].map((text) => new Date(text));
      const { rows } = await tableOf([
        ...dates.map((at) => ({ at })),
        { at: new Date(NaN) },
      ]);
      expect(rows?.map(({ at }) => at)).toEqual([
        ...dates.map((at) => at.getTime()),
        null,
      ]);
    });

    const texts = [
      ...['', ' ', ' a ', 'NULL', 'null', "it's", '"', '""', 'a,b', '\\'],
      ...['\\n', 'a\nb', 'a\r\nb', '\r', '\t', '{a: 1}', '[1]', "'x'", '='],
      ...['ünï🦆', 'a\0b', '#', '\\N', '--', '1', 'true'],
    ];

    it('keep each text as it is, also in lists and objects', async () => {
      const { types, rows } = await tableOf([
        ...texts.map((text) => ({ text, list: [text], object: { text } })),
        { text: null, list: [null], object: { text: null } },
      ]);
      expect(types).toEqual({
        text: 'VARCHAR',
        list: 'VARCHAR[]',
        object: 'STRUCT("text" VARCHAR)',
      });
      expect(rows).toEqual([
        ...texts.map((text) => ({ text, list: [text], object: { text } })),
        { text: null, list: [null], object: { text: null } },
      ]);
    });

    it('take any name of a column or field', async () => {
      const names = [
        "it's",
        'a"b',
        'a\\b',
        'a, b',
        'select',
        '__proto__x',
        '7',
      ];
      const row = Object.fromEntries(names.map((name, i) => [name, i]));
      // Objects put `2025` first, also in a row where it came late.
      const { rows } = await tableOf([
        { b: 'b', in: row },
        { ...row, 2025: 1.5, constructor: 'c' },
      ]);
      expect(rows).toEqual([
        {
          ...Object.fromEntries(names.map((name) => [name, null])),
          ...{ b: 'b', in: row, 2025: null, constructor: null },
        },
        { ...row, b: null, in: null, 2025: 1.5, constructor: 'c' },
      ]);
    });

    it('are those of lists and objects, with the fields of all', async () => {
      const at = new Date('2026-03-01T00:00:00Z');
      const { types, rows } = await tableOf([
        { tags: [], place: {}, lines: [{ sku: 'a', n: 1 }], deep: [[1], null] },
        { tags: ['x'], place: { at }, lines: [{ n: 1.5, gift: true }, null] },
        { deep: [[], [2.5, null]] },
      ]);
      expect(types).toEqual({
        tags: 'VARCHAR[]',
        place: 'STRUCT("at" TIMESTAMP)',
        lines: 'STRUCT(sku VARCHAR, n DOUBLE, gift BOOLEAN)[]',
        deep: 'DOUBLE[][]',
      });
      expect(rows).toEqual([
        {
          tags: [],
          place: { at: null },
          lines: [{ sku: 'a', n: 1, gift: null }],
          deep: [[1], null],
        },
        {
          tags: ['x'],
          place: { at: at.getTime() },
          lines: [{ sku: null, n: 1.5, gift: true }, null],
          deep: null,
        },
        { tags: null, place: null, lines: null, deep: [[], [2.5, null]] },
      ]);
    });

    it('of what has no type yet is text', async () => {
      expect(await tableOf([{ empty: {}, list: [], none: undefined }])).toEqual(
        {
          types: { empty: 'VARCHAR', list: 'VARCHAR[]', none: 'VARCHAR' },
          rows: [{ empty: '{}', list: [], none: null }],
        },
      );
    });

    it('of an object of a class come from what it gives for JSON', async () => {
      class Money {
        constructor(readonly cents: number) {}
        toJSON() {
          return this.cents / 100;
        }
      }
      expect(
        await tableOf([{ price: new Money(250), all: [new Money(100)] }]),
      ).toEqual({
        types: { price: 'DOUBLE', all: 'BIGINT[]' },
        rows: [{ price: 2.5, all: [1] }],
      });
    });

    it('can be given for some columns, in any case', async () => {
      const { types, rows } = await tableOf(
        [
          { id: 1, day: '2026-03-01', price: 1.25, meta: { a: [1n] }, any: 1 },
          { id: 2, day: null, price: 2, meta: 'none', any: 'x' },
        ],
        {
          ...{ ID: 'INTEGER', day: 'DATE', price: 'DECIMAL(10, 2)' },
          ...{ meta: 'VARCHAR', any: 'VARCHAR', note: 'VARCHAR' },
        },
      );
      expect(types).toEqual({
        ...{ id: 'INTEGER', day: 'DATE', price: 'DECIMAL(10,2)' },
        ...{ meta: 'VARCHAR', any: 'VARCHAR', note: 'VARCHAR' },
      });
      expect(rows).toEqual([
        {
          ...{ id: 1, day: Date.UTC(2026, 2, 1), price: 1.25 },
          ...{ meta: '{"a":["1"]}', any: '1', note: null },
        },
        { id: 2, day: null, price: 2, meta: 'none', any: 'x', note: null },
      ]);
    });

    it('are the columns when there are no rows', async () => {
      expect(await tableOf([], { id: 'BIGINT', day: 'DATE' })).toEqual({
        types: { id: 'BIGINT', day: 'DATE' },
        rows: [],
      });
    });
  });

  it('takes a text that is longer than a line may be in CSV', async () => {
    const long = 'ä'.repeat(1_500_000);
    const { rows } = await tableOf([{ long }, { long: 'b' }]);
    expect(rows?.map((row) => row['long'] === long)).toEqual([true, false]);
  });

  it('keeps the order and the number of many rows', async () => {
    const many = Array.from({ length: 30_000 }, (_, id) => ({ id }));
    const { rows } = await tableOf(many);
    expect(rows).toEqual(many);
  });

  describe('that cannot be a table', () => {
    const circle: Record<string, unknown> = {};
    circle['self'] = circle;
    const toJsonA: Record<string, unknown> = {};
    const toJsonB: Record<string, unknown> = { toJSON: () => toJsonA };
    toJsonA['toJSON'] = () => toJsonB;
    class SelfJson {
      readonly value = 1;
      toJSON() {
        return this;
      }
    }
    const selfJson = new SelfJson();

    it.each<
      [string, readonly object[], string, TableResourceOptions['types']?]
    >([
      ['no rows', [], 'nobody knows the columns. Give them with `types`'],
      ['rows without values', [{}], 'nobody knows the columns'],
      [
        'two types',
        [{ size: 1 }, { size: 'XL' }],
        'the column "size" has numbers and text. Give its type with `types`',
      ],
      [
        'two types further in',
        [{ a: { b: [1] } }, { a: { b: [true] } }],
        'the column "a", in "a.b[]", has numbers and booleans',
      ],
      [
        'a bigint and a fraction',
        [{ n: 1n }, { n: 0.5 }],
        'the column "n" has bigints and numbers that are not whole',
      ],
      [
        'a function',
        [{ go: () => 1 }],
        'the column "go" has a value of the kind function',
      ],
      [
        'a Map',
        [{ map: new Map() }],
        'the column "map" has a value of the kind Map',
      ],
      ['a huge bigint', [{ n: 2n ** 127n }], 'the column "n" has 170141'],
      ['a circle', [{ circle }], 'the column "circle" has objects without end'],
      [
        'cyclic toJSON()',
        [{ meta: toJsonA }],
        'the column "meta" has objects without end',
      ],
      [
        'a circle with explicit VARCHAR type',
        [{ meta: circle }],
        'circular',
        { meta: 'VARCHAR' },
      ],
      [
        'a circle with explicit STRUCT type',
        [{ meta: circle }],
        'the column "meta" has objects without end',
        { meta: 'STRUCT(self INT)' },
      ],
      [
        'one name twice',
        [{ id: 1 }, { ID: 2 }],
        'the column "ID" has "id" and "ID"',
      ],
      [
        'a row that is none',
        [ducks[0], null as never],
        'the row at index 1 is not an object',
      ],
      [
        'text in a column of numbers',
        [{ id: 1 }, { id: 'abc' }],
        `the column "id" has a value that does not fit. Could not convert string "abc" to 'INTEGER'`,
        { id: 'INTEGER' },
      ],
      [
        'a fraction in a column of whole numbers',
        [{ id: 7.5 }],
        'the column "id" is INTEGER, and has 7.5',
        { id: 'INTEGER' },
      ],
      [
        'a fraction in lists of whole numbers',
        [{ ids: [1, 7.5] }],
        'the column "ids" is int[], and has 7.5',
        { ids: 'int[]' },
      ],
      [
        'an unknown type',
        [{ id: 1 }],
        'INTGER does not exist',
        { id: 'INTGER' },
      ],
    ])('says so of %s', async (_, data, message, types) => {
      const { table, rows } = create(() => data, { types });
      await settle();
      expect(table.error()?.message).toContain(
        '[ngx-duckkit] tableResource() cannot make a table of the rows: ',
      );
      expect(table.error()?.message).toContain(message);
      expect(table.error()?.message).not.toContain('CSV');
      expect(rows.status()).toBe('error');
      expect(await left()).toEqual({ tables: 0, files: 0 });
    });

    it('handles an object whose toJSON() returns itself', async () => {
      const result = await tableOf([{ meta: selfJson }]);
      expect(result.rows).toEqual([{ meta: { value: 1 } }]);
    });

    it('rejects a cyclic array under an INTEGER[] type with TypeError', async () => {
      const ids: unknown[] = [];
      ids.push(ids);
      const { table } = create(() => [{ ids }], {
        types: { ids: 'INTEGER[]' },
      });
      await settle();
      expect(table.error()?.cause).toBeInstanceOf(TypeError);
      expect(table.error()?.message).toContain('has objects without end');
    });

    it('rejects a toJSON() fraction inside an INTEGER[] column', async () => {
      const value = { toJSON: () => 1.5 };
      const { table } = create(() => [{ ids: [value] }], {
        types: { ids: 'INTEGER[]' },
      });
      await settle();
      expect(table.error()?.cause).toBeInstanceOf(TypeError);
      expect(table.error()?.message).toContain(
        'the column "ids" is INTEGER[], and has 1.5.',
      );
    });

    it('reports a clean TypeError for a null-prototype Uint8Array', async () => {
      const bytes = new Uint8Array([1]);
      Object.setPrototypeOf(bytes, null);
      const { table } = create(() => [{ bytes }]);
      await settle();
      expect(table.error()?.cause).toBeInstanceOf(TypeError);
      expect(table.error()?.message).toContain('of the kind object');
    });

    it('has the error of DuckDB as its cause', async () => {
      const { table } = create(() => [{ id: 'x'.repeat(9999) }], {
        types: { id: 'INTEGER' },
      });
      await settle();
      expect(table.error()?.cause).toBeInstanceOf(SqlQueryError);
      expect(table.error()?.message.length).toBeLessThan(800);
    });

    it('goes on with the next rows', async () => {
      const orders = signal<readonly object[]>([]);
      const { table, rows } = create(() => orders());
      await settle();
      expect(table.status()).toBe('error');
      orders.set(ducks);
      await settle();
      expect(rows.value()).toEqual(ducks);
    });

    it('refuses a view', async () => {
      const { table } = create(() => ducks, { view: true });
      await settle();
      expect(table.error()?.message).toContain('cannot make a view of rows');
      expect(starts).toHaveLength(0);
    });
  });
});
