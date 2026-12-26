import { TestBed } from '@angular/core/testing';
import { bytesOf, textOf } from '../../../testing/files';
import { nodeDuckDB, startBlockingDuckDB } from '../../../testing/node-duckdb';
import { sql, toSqlQuery } from '../../core/sql/sql';
import { DuckDB, provideDuckDB } from '../duckdb/duckdb';
import { SqlQueryError } from '../errors/errors';
import { DuckDBTableFormat } from '../files/types';
import { WORKER_FAILURES } from '../instantiate/constants';

// Each test waits for DuckDB, which takes seconds on a busy machine.
vi.setConfig({ testTimeout: 30_000 });

describe('DuckDB.toFile()', () => {
  let blocking: Awaited<ReturnType<typeof startBlockingDuckDB>>;
  beforeAll(async () => {
    blocking = await startBlockingDuckDB();
    blocking
      .connect()
      .query(
        `CREATE TABLE ducks AS SELECT * FROM (VALUES (1, 'Teal', 7.25), (2, 'Żuraw, "mały"', NULL)) t(id, name, price)`,
      );
  }, 30_000);

  function setup() {
    const { db, calls } = nodeDuckDB(blocking);
    const instantiate = vi.fn(async () => db);
    TestBed.configureTestingModule({
      providers: [provideDuckDB({ instantiate })],
    });
    return { duckdb: TestBed.inject(DuckDB), db, calls, instantiate };
  }

  it.each([
    [
      'ducks.csv',
      'text/csv',
      'id,name,price\n1,Teal,7.25\n2,"Żuraw, ""mały""",\n',
    ],
    [
      'ducks.tsv',
      'text/tab-separated-values',
      'id\tname\tprice\n1\tTeal\t7.25\n2\t"Żuraw, ""mały"""\t\n',
    ],
    [
      'ducks.ndjson',
      'application/x-ndjson',
      '{"id":1,"name":"Teal","price":7.25}\n{"id":2,"name":"Żuraw, \\"mały\\"","price":null}\n',
    ],
    [
      'ducks.jsonl',
      'application/x-ndjson',
      '{"id":1,"name":"Teal","price":7.25}\n{"id":2,"name":"Żuraw, \\"mały\\"","price":null}\n',
    ],
  ])('writes %s', async (name, type, expected) => {
    const { duckdb, calls } = setup();
    const file = await duckdb.toFile(sql`FROM ducks ORDER BY id`, name);

    expect(file).toBeInstanceOf(File);
    expect(file).toMatchObject({ name, type });
    await expect(textOf(file)).resolves.toBe(expected);
    expect(calls.files.size).toBe(0);
  });

  it('writes a JSON file as one array', async () => {
    const file = await setup().duckdb.toFile(
      sql`FROM ducks ORDER BY id`,
      'ducks.json',
    );
    expect(file.type).toBe('application/json');
    expect(JSON.parse(await textOf(file))).toEqual([
      { id: 1, name: 'Teal', price: 7.25 },
      { id: 2, name: 'Żuraw, "mały"', price: null },
    ]);
  });

  it('writes a Parquet file, which DuckDB reads back with the same types', async () => {
    const { duckdb, db } = setup();
    const file = await duckdb.toFile(
      sql`SELECT *, DATE '2026-12-23' AS day FROM ducks ORDER BY id`,
      'Ducks.PARQUET',
    );
    expect(file).toMatchObject({
      name: 'Ducks.PARQUET',
      type: 'application/vnd.apache.parquet',
    });

    await db.registerFileBuffer('back.parquet', await bytesOf(file));
    await expect(
      duckdb.query(
        sql`SELECT id, name, price::DOUBLE AS price, typeof(day) AS type FROM 'back.parquet'`,
      ),
    ).resolves.toEqual([
      { id: 1, name: 'Teal', price: 7.25, type: 'DATE' },
      { id: 2, name: 'Żuraw, "mały"', price: null, type: 'DATE' },
    ]);
    await db.dropFile('back.parquet');
  });

  it('binds the values of the query', async () => {
    const { duckdb, calls } = setup();
    const name = `Teal'); DROP TABLE ducks; --`;
    const file = await duckdb.toFile(
      sql`SELECT id FROM ducks WHERE name = ${'Teal'} OR name = ${name}`,
      'found.csv',
    );
    await expect(textOf(file)).resolves.toBe('id\n1\n');
    expect(calls.prepared.at(-1)?.params).toEqual(['Teal', name]);
    expect(calls.closedStatements).toBe(1);
  });

  it('writes the columns of a query without rows', async () => {
    const { duckdb } = setup();
    const none = sql`SELECT id, name FROM ducks WHERE false`;
    await expect(duckdb.toFile(none, 'none.csv').then(textOf)).resolves.toBe(
      'id,name\n',
    );
    const json = await duckdb.toFile(none, 'none.json').then(textOf);
    expect(JSON.parse(json)).toEqual([]);
  });

  it('writes types that query() cannot read, as DuckDB writes them', async () => {
    const { duckdb } = setup();
    const query = sql`SELECT INTERVAL 1 DAY AS wait`;
    await expect(duckdb.query(query)).rejects.toMatchObject({
      code: 'unsupported-type',
    });
    await expect(duckdb.toFile(query, 'wait.csv').then(textOf)).resolves.toBe(
      'wait\n1 day\n',
    );
  });

  it.each([
    ['a semicolon', 'SELECT 1 AS a;'],
    ['several, with spaces', 'SELECT 1 AS a ; ;\n '],
    ['a comment', 'SELECT 1 AS a -- all of it'],
    ['a comment with a semicolon', 'SELECT 1 AS a -- all;'],
    ['a block comment', 'SELECT 1 AS a /* all */'],
  ])('takes a query that ends with %s', async (_, query) => {
    const { duckdb } = setup();
    await expect(
      duckdb.toFile(toSqlQuery(query), 'a.csv').then(textOf),
    ).resolves.toBe('a\n1\n');
  });

  it.each(['WITH d AS (FROM ducks) SELECT id FROM d', 'VALUES (1), (2)'])(
    'takes %s',
    async (query) => {
      const file = await setup().duckdb.toFile(toSqlQuery(query), 'a.csv');
      expect((await textOf(file)).trim().split('\n')).toHaveLength(3);
    },
  );

  it('gives each file its own content, also when several are asked for at once', async () => {
    const { duckdb, calls } = setup();
    const files = await Promise.all(
      Array.from({ length: 10 }, (_, i) =>
        duckdb.toFile(sql`SELECT ${i}::INTEGER AS i`, 'same.csv').then(textOf),
      ),
    );
    expect(files).toEqual(Array.from({ length: 10 }, (_, i) => `i\n${i}\n`));
    expect(calls.files.size).toBe(0);
  });

  it('writes many rows', async () => {
    const file = await setup().duckdb.toFile(
      sql`SELECT i, 'row ' || i AS t FROM range(50000) r(i)`,
      'rows.csv',
    );
    const lines = (await textOf(file)).trimEnd().split('\n');
    expect(lines).toHaveLength(50_001);
    expect(lines.at(-1)).toBe('49999,row 49999');
  });

  it('leaves no file on the disk when DuckDB runs in Node', async () => {
    const { readdirSync } = globalThis.process.getBuiltinModule('fs');
    const before = readdirSync('.');
    const { duckdb } = setup();
    for (const extension of ['csv', 'json', 'parquet'] as DuckDBTableFormat[])
      await duckdb.toFile(sql`SELECT 1 AS a`, `a.${extension}`);
    await duckdb.toFile(sql`FROM missing`, 'b.csv').catch(() => undefined);
    expect(readdirSync('.')).toEqual(before);
  });

  it('names the query that fails, and the place in it, not in the statement around it', async () => {
    const { duckdb, calls } = setup();
    const query = sql`SELECT 'żółw' AS a, nam FROM ducks`;
    const error = await duckdb
      .toFile(query, 'a.csv')
      .catch((e: unknown) => e as SqlQueryError);

    expect(error).toBeInstanceOf(SqlQueryError);
    expect(error).toMatchObject({
      code: 'query-failed',
      query,
      identifier: 'nam',
      position: query.text.indexOf('nam'),
    });
    expect((error as SqlQueryError).message).toContain(
      `LINE 1: ${query.text}\n${' '.repeat('LINE 1: '.length + query.text.indexOf('nam'))}^`,
    );
    expect(calls.files.size).toBe(0);
    await expect(duckdb.query(sql`SELECT 1 AS a`)).resolves.toEqual([{ a: 1 }]);
  });

  it('keeps the place of an error at the end inside the query', async () => {
    const query = toSqlQuery('SELECT id FROM ducks WHERE');
    await expect(setup().duckdb.toFile(query, 'a.csv')).rejects.toMatchObject({
      code: 'query-failed',
      position: query.text.length,
    });
  });

  it('refuses a name that gives no format, before DuckDB starts', async () => {
    const { duckdb, instantiate } = setup();
    for (const name of ['ducks', 'ducks.xlsx', 'ducks.csv.gz', 'csv', ''])
      await expect(duckdb.toFile(sql`FROM ducks`, name)).rejects.toThrow(
        `[ngx-duckkit] toFile() cannot write "${name}": its extension must be one of csv, tsv, parquet, json, jsonl, ndjson.`,
      );
    expect(instantiate).not.toHaveBeenCalled();
  });

  it('rejects with the reason of its signal, writes nothing when it waited, and drops the file', async () => {
    const { duckdb, calls } = setup();
    await expect(
      duckdb.toFile(sql`FROM ducks`, 'a.csv', {
        signal: AbortSignal.abort('gone'),
      }),
    ).rejects.toBe('gone');

    await duckdb.database();
    const abort = new AbortController();
    const slow = duckdb.query(sql`SELECT count(*) AS n FROM range(100000)`);
    const file = duckdb.toFile(sql`FROM ducks`, 'a.csv', abort);
    abort.abort('stopped');
    await expect(file).rejects.toBe('stopped');
    await slow;
    await duckdb.query(sql`SELECT 1`);
    expect(calls.queries.join()).not.toContain('COPY');
    expect(calls.files.size).toBe(0);
  });

  it('rejects when the worker fails while it writes', async () => {
    const { db } = nodeDuckDB(blocking);
    db.copyFileToBuffer = () => new Promise(() => undefined);
    const worker = new AbortController();
    WORKER_FAILURES.set(db, worker);
    TestBed.configureTestingModule({
      providers: [provideDuckDB({ instantiate: async () => db })],
    });
    const file = TestBed.inject(DuckDB).toFile(sql`FROM ducks`, 'a.csv');
    setTimeout(() => worker.abort(new Error('out of memory')), 300);
    await expect(file).rejects.toThrow('out of memory');
  });

  it.each([0, -1, NaN])(
    'rejects invalid timeout %s before DuckDB starts',
    async (timeout) => {
      const { duckdb, instantiate } = setup();
      await expect(
        duckdb.toFile(sql`FROM ducks`, 'a.csv', { timeout }),
      ).rejects.toThrow(RangeError);
      expect(instantiate).not.toHaveBeenCalled();
    },
  );

  it('rejects with query-timeout when COPY takes longer than timeout', async () => {
    const { db } = nodeDuckDB(blocking);
    let release!: () => void;
    const connect = db.connect.bind(db);
    db.connect = async () => {
      const connection = await connect();
      const query = connection.query.bind(connection);
      connection.query = async (text: string) => {
        if (text.startsWith('COPY ('))
          await new Promise<void>((resolve) => (release = resolve));
        return query(text);
      };
      return connection;
    };
    TestBed.configureTestingModule({
      providers: [provideDuckDB({ instantiate: async () => db })],
    });
    const file = TestBed.inject(DuckDB).toFile(sql`FROM ducks`, 'a.csv', {
      timeout: 30,
    });
    await expect(file).rejects.toMatchObject({ code: 'query-timeout' });
    release?.();
  });
});
