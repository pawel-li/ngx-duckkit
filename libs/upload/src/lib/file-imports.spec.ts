import { ApplicationRef } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  nodeDuckDB,
  startBlockingDuckDB,
  workerFailure,
} from '@ngx-duckkit/testing';
import {
  CsvOptions,
  DUCKKIT_ERROR_CODE,
  DuckDB,
  DuckkitError,
  provideDuckDB,
  sql,
  sqlIdentifier,
  sqlResource,
  toSqlQuery,
} from 'ngx-duckkit';
import { FileImportsOptions, fileImports } from './file-imports';
import {
  FILE_READERS,
  extensionOf,
  freeName,
  tableNameFor,
} from './file-readers';

const csv = (name: string, rows: number) =>
  new File(
    [
      'id,name\n',
      ...Array.from({ length: rows }, (_, i) => `${i},duck ${i}\n`),
    ],
    name,
  );

describe('fileImports', () => {
  let calls: ReturnType<typeof nodeDuckDB>['calls'];
  let db: ReturnType<typeof nodeDuckDB>['db'];
  beforeEach(async () => {
    ({ calls, db } = nodeDuckDB(await startBlockingDuckDB()));
    TestBed.configureTestingModule({
      providers: [provideDuckDB({ instantiate: async () => db })],
    });
  });

  const create = (options?: FileImportsOptions) =>
    TestBed.runInInjectionContext(() => fileImports(options));
  const read = (...table: [string, ...string[]]) =>
    TestBed.inject(DuckDB).query(sql`FROM ${sqlIdentifier(...table)}`);

  it('makes a table from a CSV file, and lets go of the file', async () => {
    const files = create();
    const [done] = await files.add([csv('Ducks.csv', 3)]);
    expect(done.error).toBeUndefined();
    expect(done).toMatchObject({ status: 'done', table: 'ducks', rowCount: 3 });
    expect((await read('ducks'))[1]).toEqual({ id: 1, name: 'duck 1' });
    expect(calls.files.size).toBe(0);
  });

  it('gives DuckDB the file to read from, not its bytes', async () => {
    const handle = vi.spyOn(db, 'registerFileHandle');
    const buffer = vi.spyOn(db, 'registerFileBuffer');
    const file = csv('ducks.csv', 3);
    const [done] = await create().add([file]);
    expect(done).toMatchObject({ status: 'done', rowCount: 3 });
    // BROWSER_FILEREADER, and past the cache of DuckDB-WASM.
    expect(handle.mock.calls).toEqual([[expect.any(String), file, 2, true]]);
    expect(buffer).not.toHaveBeenCalled();
  });

  it.each(['csv', 'tsv', 'parquet', 'json', 'jsonl', 'ndjson'])(
    'reads .%s files',
    async (extension) => {
      const file = await TestBed.inject(DuckDB).toFile(
        sql`SELECT i::INTEGER AS id, 'duck ' || i AS name FROM range(3) t(i)`,
        `ducks.${extension}`,
      );
      const [done] = await create().add([file]);
      expect(done.error).toBeUndefined();
      expect(done).toMatchObject({ table: 'ducks', rowCount: 3 });
      expect((await read('ducks'))[2]).toEqual({ id: 2, name: 'duck 2' });
      expect(calls.files.size).toBe(0);
    },
    60_000,
  );

  it('reads tab-separated files', async () => {
    await create().add([new File(['a\tb\n1\t2\n'], 'x.tsv')]);
    expect(await read('x')).toEqual([{ a: 1, b: 2 }]);
  });

  it('gives a second file with the same name another table', async () => {
    const files = create();
    const same = await Promise.all([
      files.add([csv('ducks.csv', 1), csv('DUCKS.csv', 2)]),
      files.add([csv('ducks.csv', 3)]),
    ]);
    expect(same.flat().map((f) => [f.table, f.rowCount])).toEqual([
      ['ducks', 1],
      ['ducks_2', 2],
      ['ducks_3', 3],
    ]);
  });

  it('keeps the tables of two imports apart, when both get the same file name', async () => {
    const file = () =>
      // Read at once, so that both look for a free name at the same time.
      Object.assign(csv('ducks.csv', 1), {
        arrayBuffer: async () => new TextEncoder().encode('id\n1\n').buffer,
      });
    const done = await Promise.all([
      create().add([file()]),
      create().add([file()]),
    ]);
    expect(done.flat().map((f) => [f.status, f.table])).toEqual([
      ['done', 'ducks'],
      ['done', 'ducks_2'],
    ]);
  });

  it('finds the table that is there when the schema is written in another case', async () => {
    const [, second] = await create({ schema: 'MAIN' }).add([
      csv('ducks.csv', 1),
      csv('ducks.csv', 2),
    ]);
    expect(second).toMatchObject({ status: 'done', table: 'ducks_2' });
  });

  it('takes a name that only another database has, but not one of a temporary table', async () => {
    const connection = await TestBed.inject(DuckDB).connection();
    await connection.query(`
      ATTACH ':memory:' AS other; CREATE TABLE other.ducks (i INTEGER);
      CREATE TEMP TABLE geese (i INTEGER)`);
    const done = await create().add([csv('ducks.csv', 1), csv('geese.csv', 2)]);
    expect(done.map((f) => f.table)).toEqual(['ducks', 'geese_2']);
    expect(await read('ducks')).toHaveLength(1);
  });

  it.each([
    [
      'a short row',
      'id,name\n1,a\n2\n3,"c\nd"\n',
      [
        { id: 1, name: 'a' },
        { id: 2, name: null },
        { id: 3, name: 'c\nd' },
      ],
    ],
    [
      'a total at the end',
      'id,name\n1,a\n\nTotal,1,row\n',
      [
        { id: '1', name: 'a', column2: null },
        { id: 'Total', name: '1', column2: 'row' },
      ],
    ],
    [
      'rows longer than the header',
      'id,name\n1,a,x\n',
      [{ id: 1, name: 'a', column2: 'x' }],
    ],
    ['a title', 'Report 2026\n\nid,name\n1,a\n', [{ id: 1, name: 'a' }]],
    [
      'a comma in its title',
      'Sales, December 2026\nid,name,qty\n1,a,3\n2,b,4\n',
      [
        { id: 1, name: 'a', qty: 3 },
        { id: 2, name: 'b', qty: 4 },
      ],
    ],
    [
      'commas in two titles, over text',
      'ACME, Inc.\n"Over 1,000 people"\n\nname,city,role\nAnna,Wawa,dev\n',
      [{ name: 'Anna', city: 'Wawa', role: 'dev' }],
    ],
    [
      'a short header over text',
      'city,country\nWarsaw,Poland,EU\n',
      [{ city: 'Warsaw', country: 'Poland', column2: 'EU' }],
    ],
    [
      'a short header, and spaces after every comma',
      'city, country\nWarsaw, Poland, EU\n',
      [{ city: 'Warsaw', country: ' Poland', column2: ' EU' }],
    ],
    [
      'one column of text',
      'text\nHello, world\nBye\n',
      [{ text: 'Hello, world' }, { text: 'Bye' }],
    ],
  ])(
    'keeps every row and column of a CSV file with %s',
    async (_, text, rows) => {
      const [done] = await create().add([new File([text], 'uneven.csv')]);
      expect(done).toMatchObject({ status: 'done', rowCount: rows.length });
      expect(await read('uneven')).toEqual(rows);
    },
  );

  it('replaces the table on request', async () => {
    const files = create({ onConflict: 'replace' });
    await files.add([csv('ducks.csv', 1), csv('ducks.csv', 2)]);
    expect(await read('ducks')).toHaveLength(2);
  });

  it('refuses an empty file, and keeps the table that it would replace', async () => {
    const files = create({ onConflict: 'replace' });
    await files.add([csv('ducks.csv', 2)]);
    const [empty] = await files.add([new File([], 'ducks.csv')]);
    expect(empty.status).toBe('error');
    expect(empty.error?.message).toBe('The file is empty.');
    expect(await read('ducks')).toHaveLength(2);
  });

  it('has the resources follow that show the table it replaces', async () => {
    const files = create({ onConflict: 'replace' });
    await files.add([csv('ducks.csv', 1)]);
    const ducks = TestBed.runInInjectionContext(() =>
      sqlResource(({ sql, table }) => sql`FROM ${table('ducks')}`, {
        defaultValue: [],
      }),
    );
    const settle = () => TestBed.inject(ApplicationRef).whenStable();
    await settle();
    expect(ducks.value()).toHaveLength(1);

    await files.add([csv('ducks.csv', 2)]);
    await settle();
    expect(ducks.value()).toHaveLength(2);
  });

  it('puts tables in the schema asked for', async () => {
    const connection = await TestBed.inject(DuckDB).connection();
    await connection.query('CREATE SCHEMA raw; CREATE TABLE ducks (i INTEGER)');
    const [done] = await create({ schema: 'raw' }).add([csv('ducks.csv', 1)]);
    expect(done.table).toBe('ducks');
    expect(await read('raw', 'ducks')).toHaveLength(1);
  });

  it('reports a file that fails, goes on with the next, and lets go of both', async () => {
    // A reader that fails without a download, which Node's DuckDB does not always survive.
    const files = create({
      readers: { ...FILE_READERS, '.broken': 'no_such_reader' },
    });
    const done = await files.add([
      new File(['x'], 'file.broken'),
      new File(['x'], 'photo.png'),
      new File(['x'], 'README'),
      csv('ok.csv', 1),
    ]);
    expect(done.map((f) => f.status)).toEqual([
      'error',
      'error',
      'error',
      'done',
    ]);
    expect(done[1].error?.message).toContain('Cannot read .png');
    expect(done[2].error?.message).toContain('without an extension');
    expect(calls.files.size).toBe(0);
  });

  it('reports the file whose worker crashed, which answers nothing any more', async () => {
    let crashed = false;
    const unlessCrashed =
      <A extends unknown[], T>(call: (...args: A) => Promise<T>) =>
      (...args: A) =>
        crashed ? new Promise<T>(() => undefined) : call(...args);
    const crash = async () => void (crashed = true);
    const connect = db.connect.bind(db);
    Object.assign(db, {
      connect: async () => {
        const connection = await connect();
        return {
          ...connection,
          query: unlessCrashed((text: string) => connection.query(text)),
          prepare: unlessCrashed((text: string) => connection.prepare(text)),
        };
      },
      registerFileBuffer: unlessCrashed(crash),
      registerFileHandle: unlessCrashed(crash),
      dropFile: unlessCrashed(db.dropFile.bind(db)),
    });
    const failure = workerFailure(db);
    const adding = create().add([csv('ducks.csv', 1)]);
    await vi.waitUntil(() => crashed);
    failure.abort(
      new DuckkitError(DUCKKIT_ERROR_CODE.WORKER_FAILED, 'It crashed.'),
    );
    const [done] = await adding;
    expect(done.status).toBe('error');
    expect(done.error).toMatchObject({ code: 'worker-failed' });
  });

  it('keeps hostile file names out of the SQL', async () => {
    await create().add([csv('safe.csv', 1)]);
    const [done] = await create().add([csv(`'); DROP TABLE safe; --.csv`, 1)]);
    expect(done).toMatchObject({ status: 'done', table: 'drop_table_safe' });
    expect(await read('safe')).toHaveLength(1);
  });

  it('shows each step in imports()', async () => {
    const files = create();
    // The first file is read only when the test says so.
    const slow = csv('a.csv', 1);
    let finish: () => void = () => undefined;
    const held = new Promise<void>((resolve) => (finish = resolve));
    const bytes = slow.arrayBuffer.bind(slow);
    slow.arrayBuffer = () => held.then(bytes);

    const adding = files.add([slow, csv('b.csv', 1)]);
    const statuses = () => files.imports().map((f) => f.status);
    expect(statuses()).toEqual(['waiting', 'waiting']);
    await vi.waitUntil(() => statuses()[0] === 'loading');
    expect(statuses()).toEqual(['loading', 'waiting']);
    finish();
    await adding;
    expect(files.imports().map((f) => f.status)).toEqual(['done', 'done']);
  });

  it('dismisses only what is finished', async () => {
    const files = create();
    const adding = files.add([csv('a.csv', 1)]);
    const { id } = files.imports()[0];
    files.dismiss(id);
    expect(files.imports()).toHaveLength(1);
    await adding;
    files.dismiss(id);
    expect(files.imports()).toEqual([]);
    expect(await read('a')).toHaveLength(1);
  });

  it('takes other readers', async () => {
    const files = create({ readers: { ...FILE_READERS, '.log': 'read_csv' } });
    expect(files.accept).toBe(
      '.csv,.tsv,.txt,.csv.gz,.parquet,.json,.jsonl,.ndjson,.log',
    );
    const [done] = await files.add([csv('app.log', 2)]);
    expect(done.rowCount).toBe(2);
  });
});

describe('fileImports with CSV options', () => {
  let db: ReturnType<typeof nodeDuckDB>['db'];
  beforeEach(async () => {
    ({ db } = nodeDuckDB(await startBlockingDuckDB()));
    TestBed.configureTestingModule({
      providers: [provideDuckDB({ instantiate: async () => db })],
    });
  });

  const create = (options?: FileImportsOptions) =>
    TestBed.runInInjectionContext(() => fileImports(options));
  const query = (text: string) =>
    TestBed.inject(DuckDB).query(toSqlQuery(text));

  const GOOD =
    'id;miasto;kwota;dzien\n1;Łódź;1234,50;31.12.2025\n2;Żory;3,5;01.02.2026\n';
  const BROKEN = `${GOOD}3;Śrem;brak;02.02.2026\n4;Hel;7,25;03.02.2026;x\n`;
  const csv: CsvOptions = {
    delim: ';',
    decimal_separator: ',',
    dateformat: '%d.%m.%Y',
    types: { kwota: 'DOUBLE' },
  };

  async function gzip(text: string): Promise<BlobPart> {
    const packed = new CompressionStream('gzip');
    const writer = packed.writable.getWriter();
    void writer.write(new TextEncoder().encode(text));
    void writer.close();
    const parts: BlobPart[] = [];
    const reader = packed.readable.getReader();
    for (let part = await reader.read(); !part.done; part = await reader.read())
      parts.push(part.value);
    return new Blob(parts).arrayBuffer();
  }

  it('reads a European file, and other files without them', async () => {
    const json = await TestBed.inject(DuckDB).toFile(
      sql`SELECT 1 AS a`,
      'other.json',
    );
    const done = await create({ csv }).add([
      new File([GOOD], 'ceny.csv'),
      new File([GOOD], 'ceny.txt'),
      json,
    ]);
    expect(done.map((f) => [f.error, f.table, f.rowCount])).toEqual([
      [undefined, 'ceny', 2],
      [undefined, 'ceny_2', 2],
      [undefined, 'other', 1],
    ]);
    expect(done[0]).not.toHaveProperty('rejectedRows');
    expect(
      await query('SELECT miasto, kwota, dzien::VARCHAR AS dzien FROM ceny'),
    ).toEqual([
      { miasto: 'Łódź', kwota: 1234.5, dzien: '2025-12-31' },
      { miasto: 'Żory', kwota: 3.5, dzien: '2026-02-01' },
    ]);
  }, 30_000);

  it('says which rows were left out, and leaves nothing else behind', async () => {
    const [done, good] = await create({
      csv: { ...csv, ignore_errors: true },
    }).add([new File([BROKEN], 'ceny.csv'), new File([GOOD], 'dobre.csv')]);
    expect(done).toMatchObject({ status: 'done', rowCount: 2 });
    expect(done.rejectedRows).toEqual({
      count: 2,
      first: [
        {
          line: 4,
          column: 'kwota',
          reason: expect.stringContaining('"brak"'),
          text: '3;Śrem;brak;02.02.2026',
        },
        {
          line: 5,
          reason: expect.stringContaining('Expected Number of Columns: 4'),
          text: '4;Hel;7,25;03.02.2026;x',
        },
      ],
    });
    expect(good).toMatchObject({ status: 'done', rowCount: 2 });
    expect(good).not.toHaveProperty('rejectedRows');
    expect(
      await query('SELECT table_name AS name FROM duckdb_tables() ORDER BY 1'),
    ).toEqual([{ name: 'ceny' }, { name: 'dobre' }]);
  });

  it('keeps rows longer than the header, as without options', async () => {
    const [done] = await create({ csv: { delim: ';' } }).add([
      new File(['id;name\n1;a;x\n2;b;y\n'], 'uneven.csv'),
    ]);
    expect(done).toMatchObject({ status: 'done', rowCount: 2 });
    expect(await query('FROM uneven')).toEqual([
      { id: 1, name: 'a', column2: 'x' },
      { id: 2, name: 'b', column2: 'y' },
    ]);
  });

  it.each([
    ['even rows', 'id,name\n1,a\n2,b\n', 2],
    ['rows longer than the header', 'id,name\n1,a,x\n', 1],
    ['a title', 'Report 2026\n\nid,name\n1,a\n', 1],
  ])('reads a .csv.gz file with %s', async (_, text, rowCount) => {
    const [done] = await create().add([
      new File([await gzip(text)], 'Ducks.csv.gz'),
    ]);
    expect(done.error).toBeUndefined();
    expect(done).toMatchObject({ table: 'ducks', rowCount });
    expect((await query('FROM ducks'))[0]).toMatchObject({ id: 1, name: 'a' });
  });

  it('reads mixed-case .CSV.GZ and .TXT files', async () => {
    const done = await create().add([
      new File([await gzip('id,name\n1,a\n')], 'Ducks.CSV.GZ'),
      new File(['id,name\n2,b\n'], 'notes.TXT'),
    ]);
    expect(done.map((f) => [f.error, f.table, f.rowCount])).toEqual([
      [undefined, 'ducks', 1],
      [undefined, 'notes', 1],
    ]);
  });

  it('says what to do about an encoding that DuckDB does not read', async () => {
    const files = create({ csv: { encoding: 'windows-1250' } });
    const [done] = await files.add([new File(['a\n1\n'], 'a.csv')]);
    expect(done.status).toBe('error');
    expect(done.error?.message).toContain('TextDecoder');
  });

  it('quotes non-CSV paths safely when a custom reader extension contains a single quote', async () => {
    const files = create({
      readers: { ".q'csv": 'read_csv_auto' },
    });
    const [done] = await files.add([new File(['id\n1\n'], "odd.q'csv")]);
    expect(done.error).toBeUndefined();
    expect(done).toMatchObject({ status: 'done', table: 'odd', rowCount: 1 });
  });

  it('leaves no rejects temp tables behind when a CSV import with ignore_errors fails', async () => {
    const files = create({
      schema: 'missing_schema',
      csv: { ignore_errors: true, header: true },
    });
    const [failed] = await files.add([
      new File(['id,n\n1,1\nbad,2,3\n'], 'bad.csv'),
    ]);
    expect(failed.status).toBe('error');
    const left = await query(
      "SELECT table_name AS name FROM duckdb_tables() WHERE starts_with(table_name, 'ngx_duckkit_rejects_')",
    );
    expect(left).toEqual([]);
  });

  it('dismisses done and error entries while keeping waiting and loading entries', async () => {
    const files = create();
    const slow = new File(['id,name\n0,duck 0\n'], 'slow.csv');
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => (release = resolve));
    const bytes = slow.arrayBuffer.bind(slow);
    slow.arrayBuffer = () => held.then(bytes);

    const adding = files.add([
      slow,
      new File([], 'empty.csv'),
      new File(['id,name\n1,duck 1\n'], 'next.csv'),
    ]);
    await vi.waitUntil(() => files.imports()[0]?.status === 'loading');
    const [loading, , waiting] = files.imports();
    expect(loading.status).toBe('loading');
    expect(waiting.status).toBe('waiting');
    files.dismiss(loading.id);
    files.dismiss(waiting.id);
    expect(files.imports().map((e) => e.file.name)).toEqual([
      'slow.csv',
      'empty.csv',
      'next.csv',
    ]);
    release();
    const finished = await adding;
    expect(finished.map((e) => e.status)).toEqual(['done', 'error', 'done']);
    files.dismiss(finished[0].id);
    files.dismiss(finished[1].id);
    expect(files.imports().map((e) => e.file.name)).toEqual(['next.csv']);
  });

  it('notifies only resources tracking the target schema when importing outside main', async () => {
    const duckdb = TestBed.inject(DuckDB);
    await duckdb.exec(
      sql`CREATE SCHEMA analytics; CREATE TABLE main.sales AS SELECT 1 AS id; CREATE TABLE analytics.sales AS SELECT 10 AS id`,
    );
    const mainSales = TestBed.runInInjectionContext(() =>
      sqlResource<{ id: number }>(
        ({ sql, table }) => sql`FROM ${table('sales')}`,
        {
          defaultValue: [],
        },
      ),
    );
    const analyticsSales = TestBed.runInInjectionContext(() =>
      sqlResource<{ id: number }>(
        ({ sql, table }) => sql`FROM ${table('analytics', 'sales')}`,
        { defaultValue: [] },
      ),
    );
    const settle = () => TestBed.inject(ApplicationRef).whenStable();
    await settle();
    expect(mainSales.value()).toEqual([{ id: 1 }]);
    expect(analyticsSales.value()).toEqual([{ id: 10 }]);

    const files = create({ schema: 'analytics', onConflict: 'replace' });
    const [done] = await files.add([new File(['id\n20\n'], 'sales.csv')]);
    expect(done.status).toBe('done');
    await settle();
    expect(analyticsSales.value()).toEqual([{ id: 20 }]);
    expect(duckdb.tableVersion('sales')).toBe(0);
    expect(duckdb.tableVersion('analytics', 'sales')).toBe(1);
  });
});

describe('table names', () => {
  it.each([
    ['Q1 Sales (final).csv', 'q1_sales_final'],
    ['2026-orders.csv', 't_2026_orders'],
    ['zamówienia.csv', 'zamowienia'],
    ['データ.csv', 'データ'],
    ['a.b.csv', 'a_b'],
    ['ceny.csv.gz', 'ceny'],
    ['---.csv', 'data'],
    ['.csv', 'csv'],
    ['foo..csv', 'foo'],
  ])('%s gives %s', (file, table) => expect(tableNameFor(file)).toBe(table));

  it('finds extensions', () => {
    expect(extensionOf('A.CSV')).toBe('.csv');
    expect(extensionOf('a.b.parquet')).toBe('.parquet');
    expect(extensionOf('none')).toBe('');
    expect(extensionOf('.hidden')).toBe('');
    expect(extensionOf('.csv')).toBe('');
    expect(extensionOf('foo..csv')).toBe('.csv');
    expect(extensionOf('..csv')).toBe('.csv');
    expect(extensionOf('a.b.CSV.gz')).toBe('.csv.gz');
    expect(extensionOf('a.gz')).toBe('.gz');
    expect(extensionOf('a.log.gz', ['.gz', '.log.gz'])).toBe('.log.gz');
  });

  it('finds a free name, ignoring case', () => {
    expect(freeName('a', ['A', 'a_2'])).toBe('a_3');
    expect(freeName('a', ['b'])).toBe('a');
  });
});
