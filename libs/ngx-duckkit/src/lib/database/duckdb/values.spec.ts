import { TestBed } from '@angular/core/testing';
import type { AsyncDuckDB } from '@duckdb/duckdb-wasm';
import { bytesOf, textOf } from '../../../testing/files';
import {
  NodeDuckDBCalls,
  nodeDuckDB,
  startBlockingDuckDB,
} from '../../../testing/node-duckdb';
import { MAX_BOUND_VALUES } from '../../core/sql/constants';
import { sqlLiteral } from '../../core/sql/literals';
import { sql, sqlIdentifier, sqlJoin, toSqlQuery } from '../../core/sql/sql';
import { SqlParam, SqlQuery } from '../../core/sql/types';
import { DuckDB, provideDuckDB } from './duckdb';

// Values of several MB take a while on a busy machine.
vi.setConfig({ testTimeout: 30_000 });

// What the `sql` tag, sqlJoin() and sqlLiteral() make, run by the real DuckDB.
describe('values in SQL', () => {
  let blocking: Awaited<ReturnType<typeof startBlockingDuckDB>>;
  let db: AsyncDuckDB;
  let calls: NodeDuckDBCalls;
  let duckdb: DuckDB;

  beforeAll(async () => {
    blocking = await startBlockingDuckDB();
  });

  beforeEach(async () => {
    ({ db, calls } = nodeDuckDB(blocking));
    TestBed.configureTestingModule({
      providers: [provideDuckDB({ instantiate: async () => db })],
    });
    duckdb = TestBed.inject(DuckDB);
    await duckdb.query(
      sql`CREATE OR REPLACE TABLE sales AS SELECT * FROM (VALUES (1, 'EMEA', 30), (2, 'APAC', 10), (3, 'EMEA', 20)) t(id, region, amount)`,
    );
  });

  /** The only value of the only row. */
  async function valueOf(query: SqlQuery): Promise<unknown> {
    const rows = await duckdb.query(query);
    expect(rows).toHaveLength(1);
    const values = Object.values(rows[0]);
    expect(values).toHaveLength(1);
    return values[0];
  }

  describe('of each kind', () => {
    it.each<[SqlParam, string]>([
      [0, 'INTEGER'],
      [-0, 'INTEGER'],
      [-5, 'INTEGER'],
      [2 ** 31 - 1, 'INTEGER'],
      [2 ** 31, 'BIGINT'],
      [Number.MIN_SAFE_INTEGER, 'BIGINT'],
      [2 ** 53, 'DOUBLE'],
      [0.5, 'DOUBLE'],
      [-1.5e-7, 'DOUBLE'],
      [1e21, 'DOUBLE'],
      [Number.MAX_VALUE, 'DOUBLE'],
      [Number.MIN_VALUE, 'DOUBLE'],
      [5n, 'INTEGER'],
      [2n ** 62n, 'BIGINT'],
      [-(2n ** 127n), 'HUGEINT'],
      [2n ** 127n - 1n, 'HUGEINT'],
      // DuckDB would read it as another type, so it is text.
      [2n ** 127n, 'VARCHAR'],
      [Infinity, 'VARCHAR'],
      [true, 'BOOLEAN'],
      ['5', 'VARCHAR'],
      [new Date(0), 'VARCHAR'],
      [new Uint8Array([1]), 'BLOB'],
      [null, '"NULL"'],
      [undefined, '"NULL"'],
      [NaN, '"NULL"'],
    ])('sends %s as %s', async (value, type) => {
      expect(await valueOf(sql`SELECT typeof(${value})`)).toBe(type);
    });

    it('sends each number exactly', async () => {
      const random = new Float64Array(
        crypto.getRandomValues(new Uint8Array(16_000)).buffer,
      );
      const values = [
        ...random.filter(Number.isFinite),
        ...[0.1, 1 / 3, 2 ** 53, 2 ** 53 + 2, 1e22, 123456789.125],
        ...[Number.MAX_VALUE, Number.MIN_VALUE, 2.2250738585072014e-308],
        ...[Number.MAX_SAFE_INTEGER, Number.MIN_SAFE_INTEGER, -(2 ** 31)],
      ];
      const rows = await duckdb.query<{ v: number }>(
        sql`SELECT unnest([${sqlJoin(values)}])::DOUBLE AS v`,
      );
      expect(rows.map(({ v }) => v)).toEqual(values);

      for (const value of [
        2n ** 63n,
        -(2n ** 63n),
        2n ** 127n,
        5n - 2n ** 127n,
      ])
        expect(await valueOf(sql`SELECT ${value}::VARCHAR`)).toBe(`${value}`);
    });

    it.each<[string, SqlParam, SqlParam]>([
      ['VARCHAR', "it's", 'b'],
      ['INTEGER', 42, -7],
      ['BIGINT', 2n ** 62n, 5],
      ['HUGEINT', -(2n ** 100n), 5],
      ['DOUBLE', -0.1, Infinity],
      ['DECIMAL(9, 2)', 12.34, 7n],
      ['BOOLEAN', false, true],
      ['DATE', new Date(Date.UTC(2026, 11, 25)), '2026-12-24'],
      ['TIMESTAMP', new Date(1766666666123), '2026-12-24 10:00:00'],
      ['TIMESTAMPTZ', new Date(1766666666123), new Date(0)],
      ['BLOB', Uint8Array.from({ length: 256 }, (_, i) => i), new Uint8Array()],
      ['UUID', crypto.randomUUID(), crypto.randomUUID()],
    ])('writes and finds a %s', async (type, value, other) => {
      const count = (where: SqlQuery) =>
        valueOf(sql`SELECT count(*) FROM kinds WHERE ${where}`);
      const all = [value, other];

      // In DDL no value can be a parameter.
      await duckdb.query(
        sql`CREATE OR REPLACE TABLE kinds (v ${toSqlQuery(type)} DEFAULT ${sqlLiteral(value)})`,
      );
      await duckdb.query(sql`INSERT INTO kinds DEFAULT VALUES`);
      await duckdb.query(
        sql`INSERT INTO kinds VALUES (${null}), ${sqlJoin([all, [undefined]].flatMap((list) => list.map((item) => [item])))}`,
      );

      expect(await count(sql`v = ${value}`)).toBe(2);
      expect(await count(sql`v IN ${all}`)).toBe(3);
      expect(await count(sql`v IN ${[]}`)).toBe(0);
      expect(await count(sql`v NOT IN ${[]}`)).toBe(5);
      expect(await count(sql`v IS NOT DISTINCT FROM ${null}`)).toBe(2);
      expect(await count(sql`v = ${null}`)).toBe(0);

      await duckdb.query(
        sql`CREATE OR REPLACE VIEW found AS SELECT * FROM kinds WHERE v = ${sqlLiteral(value)} OR v IN ${sqlLiteral([other])}`,
      );
      expect(await valueOf(sql`SELECT count(*) FROM found`)).toBe(3);
      await duckdb.query(sql`DROP VIEW found`);

      await duckdb.query(sql`UPDATE kinds SET v = ${other}`);
      await duckdb.query(sql`DELETE FROM kinds WHERE v = ${other}`);
      expect(await count(sql`true`)).toBe(0);
    });

    it('gives back bytes and text as they were', async () => {
      const bytes = Uint8Array.from({ length: 256 }, (_, i) => i);
      const text = String.fromCharCode(...bytes);

      expect(
        await duckdb.query(
          sql`SELECT ${bytes} AS bytes, ${new Uint8Array()} AS none, ${text} AS text, ${sqlLiteral(text)} AS literal, ${'🦆\ud83e'} AS cut`,
        ),
      ).toEqual([
        { bytes, none: new Uint8Array(), text, literal: text, cut: '🦆\ufffd' },
      ]);
    });

    it('keeps a byte order mark at the start of a text, in short and in long ones', async () => {
      for (const text of [
        '\uFEFFduck',
        '\uFEFF',
        '\uFEFF' + 'duck'.repeat(500),
      ])
        expect(await valueOf(sql`SELECT ${text} AS text`)).toBe(text);
    });

    it('takes null where a number can be', async () => {
      expect(
        await duckdb.query(
          sql`SELECT amount * ${null} AS a, abs(${undefined}) AS b, coalesce(${NaN}, amount) AS c FROM sales WHERE id = 1 AND ${null} IS ${null}`,
        ),
      ).toEqual([{ a: null, b: null, c: 30 }]);
      expect(
        await duckdb.query(sql`SELECT * FROM (VALUES (${null}), (${1})) t(v)`),
      ).toEqual([{ v: null }, { v: 1 }]);
    });

    it('gives a new table the types of its values', async () => {
      await duckdb.query(
        sql`CREATE OR REPLACE TABLE made AS SELECT ${1} AS a, ${3e9} AS b, ${0.5} AS c, ${'x'} AS d, ${true} AS e, ${new Uint8Array(1)} AS f`,
      );
      const columns = await duckdb.query(
        sql`SELECT column_type AS type FROM (DESCRIBE made)`,
      );
      expect(columns.map(({ type }) => type)).toEqual([
        'INTEGER',
        'BIGINT',
        'DOUBLE',
        'VARCHAR',
        'BOOLEAN',
        'BLOB',
      ]);
    });

    it('sends the numbers of a copy of a query as numbers too, as for a refresh', async () => {
      const copy = Object.freeze({ ...sql`SELECT typeof(${1})` });

      expect(await valueOf(copy)).toBe('INTEGER');
      // As before, as its text may have been changed.
      expect(
        await valueOf(toSqlQuery({ text: copy.text, params: copy.params })),
      ).toBe('DOUBLE');
    });
  });

  describe('in the plan of DuckDB', () => {
    const plan = async (query: SqlQuery) => {
      const [row] = await duckdb.query(sql`EXPLAIN ${query}`);
      // DuckDB 2 writes other spaces than DuckDB 1.
      return String(row['explain_value']).replace(/[\s│]+/g, '');
    };

    it('casts no column in a filter by numbers', async () => {
      const filters = [
        [sql`id = ${2}`, 'id=2'],
        [sql`id = ${2n}`, 'id=2'],
        [sql`id > ${1}`, 'id>1'],
        [sql`id IN ${[1, 3]}`, 'idIN(1,3)'],
      ] as const;
      for (const [filter, text] of filters) {
        const found = await plan(sql`SELECT * FROM sales WHERE ${filter}`);
        expect(found).toContain(text);
        // DuckDB 1 casts every id to a DOUBLE for a bound number.
        expect(found).not.toContain('CAST');
      }
    });
  });

  describe('where DuckDB takes no parameter', () => {
    const idsBy = async (order: SqlQuery) => {
      const rows = await duckdb.query(sql`SELECT * FROM sales ${order}`);
      return rows.map(({ id }) => id);
    };

    it('sorts by the number of a column', async () => {
      expect(await idsBy(sql`ORDER BY ${3}`)).toEqual([2, 3, 1]);
      expect(await idsBy(sql`ORDER BY ${2}, ${3} DESC`)).toEqual([2, 1, 3]);
      await expect(idsBy(sql`ORDER BY ${4}`)).rejects.toThrow(
        'ORDER term out of range - should be between 1 and 3',
      );
    });

    it('sorts by the name of a column with sqlIdentifier(), and not by text', async () => {
      const [amount, down] = ['amount', true];

      expect(
        await idsBy(
          sql`ORDER BY ${sqlIdentifier(amount)} ${down ? sql`DESC` : sql``}`,
        ),
      ).toEqual([1, 3, 2]);
      await expect(idsBy(sql`ORDER BY ${amount}`)).rejects.toThrow(
        'Parameter not supported in ORDER BY clause',
      );
    });

    it('groups by the number of a column, and by an expression with a number', async () => {
      expect(
        await duckdb.query(
          sql`SELECT region, sum(amount) AS sum FROM sales GROUP BY ${1} ORDER BY ${1}`,
        ),
      ).toEqual([
        { region: 'APAC', sum: 10 },
        { region: 'EMEA', sum: 50 },
      ]);
      expect(
        await duckdb.query(
          sql`SELECT amount // ${20} AS part, count(*) AS n FROM sales GROUP BY amount // ${20} ORDER BY part`,
        ),
      ).toEqual([
        { part: 0, n: 1 },
        { part: 1, n: 2 },
      ]);
    });

    it('takes numbers in DDL and types', async () => {
      await duckdb.query(
        sql`CREATE OR REPLACE TABLE stars (n INTEGER DEFAULT ${3} CHECK (n <= ${5}), price DECIMAL(${10}, ${2}) DEFAULT ${-1.5})`,
      );
      await duckdb.query(
        sql`ALTER TABLE stars ADD COLUMN size INT DEFAULT ${7}`,
      );
      await duckdb.query(sql`INSERT INTO stars DEFAULT VALUES`);
      await expect(
        duckdb.query(sql`INSERT INTO stars (n) VALUES (${6})`),
      ).rejects.toMatchObject({ kind: 'Constraint' });
      await duckdb.query(
        sql`CREATE OR REPLACE VIEW few AS SELECT * FROM stars WHERE n > ${2} LIMIT ${1}`,
      );
      await duckdb.query(sql`CREATE OR REPLACE MACRO twice(x) AS x * ${2}`);

      expect(
        await duckdb.query(
          sql`SELECT *, twice(n) AS more, DATE '2026-12-25' - INTERVAL ${3} DAY = '2026-12-22' AS ok FROM few USING SAMPLE ${5} ROWS`,
        ),
      ).toEqual([{ n: 3, price: -1.5, size: 7, more: 6, ok: true }]);
    });

    it('takes any value there with sqlLiteral()', async () => {
      const text = "it's; DROP TABLE sales; --";
      // Several statements, which can have no parameters.
      await duckdb.query(sql`
        CREATE OR REPLACE TABLE notes (note VARCHAR DEFAULT ${sqlLiteral(text)}, made DATE);
        ALTER TABLE notes ADD COLUMN size INT DEFAULT ${sqlLiteral(null)};
        INSERT INTO notes (made) VALUES (${sqlLiteral(new Date(Date.UTC(2026, 11, 25)))});
        COMMENT ON TABLE notes IS ${sqlLiteral(text)};
        CREATE OR REPLACE VIEW mine AS SELECT * FROM notes WHERE note IN ${sqlLiteral([text, 'b'])};
        CREATE OR REPLACE MACRO greet(who) AS ${sqlLiteral("it's ")} || who;
        ATTACH ${sqlLiteral(':memory:')} AS extra;
        DETACH extra;`);

      expect(
        await duckdb.query(
          sql`SELECT mine.*, comment, greet('me') AS greeting FROM mine, duckdb_tables() WHERE table_name = ${'notes'}`,
        ),
      ).toEqual([
        {
          note: text,
          made: Date.UTC(2026, 11, 25),
          size: null,
          comment: text,
          greeting: "it's me",
        },
      ]);
    });

    it('pivots by a list, and from a filtered source with sqlLiteral()', async () => {
      const pivot = [{ APAC: 10, EMEA: 50 }];

      expect(
        await duckdb.query(
          sql`PIVOT (SELECT region, amount FROM sales WHERE amount > ${5}) ON region IN ${['APAC', 'EMEA']} USING sum(amount)`,
        ),
      ).toEqual(pivot);
      // Without the list, DuckDB 1 makes several statements of it, which take no value.
      expect(
        await duckdb.query(
          sql`PIVOT (SELECT region, amount FROM sales WHERE amount > ${sqlLiteral(5)}) ON region USING sum(amount)`,
        ),
      ).toEqual(pivot);
    });

    it('reads files whose names are values', async () => {
      const names = ["it's 1.parquet", 'b.parquet'];
      for (const name of names) {
        const file = await duckdb.toFile(sql`SELECT ${name} AS name`, name);
        await db.registerFileBuffer(name, await bytesOf(file));
      }
      const count = (from: SqlQuery) => valueOf(sql`SELECT count(*) ${from}`);
      const list = sql`[${sqlJoin(names)}]`;

      expect(await count(sql`FROM read_parquet(${names[0]})`)).toBe(1);
      expect(await count(sql`FROM read_parquet(${list})`)).toBe(2);
      await duckdb.query(
        sql`CREATE OR REPLACE VIEW files AS FROM read_parquet([${sqlJoin(names.map((name) => sqlLiteral(name)))}])`,
      );
      expect(await count(sql`FROM files`)).toBe(2);
      // DuckDB would read them when a later test looks at the catalog.
      await duckdb.query(sql`DROP VIEW files`);
      await Promise.all(names.map((name) => db.dropFile(name)));
    });
  });

  describe('composed', () => {
    it('joins filters, rows, and the items of a list', async () => {
      const filters = [sql`amount > ${5}`, sql`region = ${'EMEA'}`];
      const where = sqlJoin(filters, sql` AND `);
      expect(
        await valueOf(sql`SELECT sum(amount) FROM sales WHERE ${where}`),
      ).toBe(50);

      const rows = [
        [4, 'LATAM', 5],
        [5, null, 1.5],
      ];
      await duckdb.query(sql`INSERT INTO sales VALUES ${sqlJoin(rows)}`);
      expect(
        await valueOf(
          sql`SELECT list_sum([${sqlJoin([1, 2])}]) + count(*) FROM sales`,
        ),
      ).toBe(8);
    });

    it('takes values in a comment for nothing, as in a line that is commented out', async () => {
      expect(
        await duckdb.query(sql`
          SELECT id FROM sales
          -- WHERE region = ${'APAC'} AND id = ${7}
          WHERE amount = ${10} /* OR amount = ${20} */ AND region = ${'APAC'}`),
      ).toEqual([{ id: 2 }]);
    });

    it('gives each text to its own place, also where DuckDB 1 counts in another order', async () => {
      await duckdb.query(
        sql`DELETE FROM sales USING (SELECT ${'x'} AS a) other WHERE region = ${'APAC'} AND a = ${'x'}`,
      );
      expect(await valueOf(sql`SELECT count(*) FROM sales`)).toBe(2);

      expect(
        await valueOf(
          sql`SELECT max(region || ${'!'} ORDER BY region = ${'a'}) FILTER (region <> ${'b'}) FROM sales`,
        ),
      ).toBe('EMEA!');

      const name = "it's.csv";
      // In Node, DuckDB would write to the disk.
      await db.registerFileBuffer(name, new Uint8Array(0));
      await duckdb.query(
        sql`COPY (SELECT id, ${'a'} AS a FROM sales) TO ${name} (DELIMITER ${';'}, HEADER ${false}, USE_TMP_FILE false)`,
      );
      const file = await db.copyFileToBuffer(name);
      expect(new TextDecoder().decode(file)).toBe('1;a\n3;a\n');
      await db.dropFile(name);
    });

    it('keeps a query with values one statement', async () => {
      await expect(
        duckdb.query(
          sql`DELETE FROM sales WHERE id = ${1}; DELETE FROM sales WHERE id = ${2}`,
        ),
      ).rejects.toThrow('multiple statements');
      expect(await valueOf(sql`SELECT count(*) FROM sales`)).toBe(3);
    });

    it('refuses a value in quotes, before DuckDB gets it', async () => {
      const found = duckdb.query(
        sql`SELECT * FROM sales WHERE region LIKE '%${1}%'`,
      );
      await expect(found).rejects.toMatchObject({
        code: 'query-failed',
        message: expect.stringMatching(/A value is in quotes: '%\?%'/),
        cause: expect.any(TypeError),
      });
      expect(calls.prepared).toEqual([]);
    });
  });

  describe('of many MB', () => {
    // What DuckDB could take for the end of the text, or change, or not take at all.
    const part = `it's "a" \\' \0 -- /* 🦆 ż \u00a0\u200b $$ \r\n`;
    const huge = part.repeat(100_000);

    afterEach(async () => {
      expect(await valueOf(sql`SELECT count(*) FROM sales`)).toBe(3);
    });

    it('sends text of any size', async () => {
      expect(huge.length).toBeGreaterThan(3_000_000);
      for (const text of [huge, "it's ".repeat(300_000)]) {
        // Where DuckDB makes hard spaces plain ones in the quotes that follow.
        const [row] = await duckdb.query(
          sql`SELECT /* it's */ ${text} AS text, ${text}::VARCHAR AS again, ${7} AS n`,
        );
        // Not toEqual(), which would print both.
        expect(row['text'] === text && row['again'] === text).toBe(true);
        expect(row['n']).toBe(7);
      }
    });

    it('sends bytes of any size', async () => {
      const bytes = Uint8Array.from({ length: 1.5e6 }, (_, i) => i * 7);
      const [row] = await duckdb.query(sql`SELECT ${bytes} AS bytes`);
      const back = row['bytes'] as Uint8Array;

      expect(back.length).toBe(bytes.length);
      expect(back.every((byte, i) => byte === bytes[i])).toBe(true);
    });

    it('sends lists of any length', async () => {
      const count = (list: SqlParam[]) =>
        valueOf(sql`SELECT count(*) FROM sales WHERE id IN ${list}`);

      expect(await count(Array.from({ length: 150_000 }, (_, i) => i))).toBe(3);
      expect(
        await count(Array.from({ length: 60_000 }, (_, i) => `${i}`)),
      ).toBe(3);
      const flags = Array(MAX_BOUND_VALUES + 1).fill(true);
      for (const list of [flags, flags.slice(1)])
        expect(
          await valueOf(
            sql`SELECT count(*) FROM sales WHERE (id = 1) IN ${list}`,
          ),
        ).toBe(1);
      expect(calls.prepared.slice(-2).map(({ params }) => params)).toEqual([
        [],
        flags.slice(1),
      ]);
    });

    it('writes many rows', async () => {
      const rows = Array.from({ length: 16_000 }, (_, i) => [
        i,
        `it's ${i}`,
        i % 2 ? null : i / 8,
        i % 3 === 0,
      ]);
      await duckdb.query(
        sql`CREATE OR REPLACE TABLE many (id INT, name VARCHAR, part DOUBLE, third BOOLEAN)`,
      );
      await duckdb.query(sql`INSERT INTO many VALUES ${sqlJoin(rows)}`);

      expect(
        await duckdb.query(
          sql`SELECT count(*) AS n, count(part) AS parts, sum(part) AS sum, count_if(third) AS thirds, max(length(name)) AS longest FROM many`,
        ),
      ).toEqual([
        {
          n: 16_000,
          parts: 8_000,
          sum: 7_999_000,
          thirds: 5_334,
          longest: 10,
        },
      ]);
    });

    it('refuses too much in a query written by hand, and DuckDB goes on', async () => {
      for (const params of [['x'.repeat(1.1e6)], Array(300_000).fill('a')]) {
        const list = params.map(() => '?').join();
        const query = toSqlQuery({ text: `SELECT 1 IN (${list})`, params });
        await expect(duckdb.query(query)).rejects.toMatchObject({
          code: 'query-failed',
          message: expect.stringContaining('Build the query with the sql tag'),
        });
      }
    });
  });

  describe('before an error', () => {
    const before = [
      ['no values', sql`region`],
      ['numbers', sql`${1}, ${-2.5}, ${123456789}, id IN ${[1000, 2000]}`],
      [
        'values of all kinds',
        sql`${'ż'}, ${5n}, ${null}, ${new Uint8Array(9)}`,
      ],
      ['text of 1 MB', sql`${'ż'.repeat(5e5)}, ${1}`],
    ] as const;

    it.each(before)('gives its place after %s', async (_, values) => {
      const query = sql`SELECT 'żółw' AS name, ${values},
          nope FROM sales WHERE id = ${5}`;
      const place = {
        kind: 'Binder',
        position: query.text.indexOf('nope'),
        message: expect.stringMatching(/\n\nLINE 2: {11}nope .*\n {18}\^$/),
        query,
      };
      await expect(duckdb.query(query)).rejects.toMatchObject(place);
      await expect(duckdb.toFile(query, 'a.csv')).rejects.toMatchObject(place);
    });
  });

  it('writes a file from a query with numbers', async () => {
    const file = await duckdb.toFile(
      sql`SELECT id, typeof(${1}) AS type FROM sales WHERE id IN ${[1, 2]} ORDER BY ${1};`,
      'sales.csv',
    );
    expect(await textOf(file)).toBe('id,type\n1,INTEGER\n2,INTEGER\n');
  });
});
