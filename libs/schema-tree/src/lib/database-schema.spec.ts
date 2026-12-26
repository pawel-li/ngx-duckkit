import { ApplicationRef, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { nodeDuckDB, startBlockingDuckDB } from '@ngx-duckkit/testing';
import {
  DuckDB,
  provideDuckDB,
  sql,
  sqlIdentifier,
  tableResource,
} from 'ngx-duckkit';
import { databaseSchema } from './database-schema';
import { SchemaNode } from './types';

const outline = (nodes: readonly SchemaNode[], depth = 0): string[] =>
  nodes.flatMap((node) => [
    `${'  '.repeat(depth)}${node.kind} ${node.name}${node.dataType ? ` ${node.dataType}` : ''}`,
    ...outline(node.children, depth + 1),
  ]);

describe('databaseSchema', () => {
  beforeEach(async () => {
    // A database of its own for each test, as each one lists all there is.
    const { db } = nodeDuckDB(await startBlockingDuckDB());
    TestBed.configureTestingModule({
      providers: [provideDuckDB({ instantiate: async () => db })],
    });
  });

  const settled = () => TestBed.inject(ApplicationRef).whenStable();
  const run = async (text: string) =>
    (await TestBed.inject(DuckDB).connection()).query(text);
  const create = () => TestBed.runInInjectionContext(() => databaseSchema());

  /** Stands in for a `DuckDB` whose status the test sets. */
  const fake = (status: unknown, query: unknown) => ({
    status,
    query,
    schemaVersion: () => 0,
  });

  it('is empty for an empty database', async () => {
    const schema = create();
    await settled();
    expect(schema.nodes()).toEqual([]);
    expect(schema.completion()).toEqual({});
    expect(schema.error()).toBeUndefined();
  });

  it('counts rows as numbers, also where 64-bit integers are bigint', async () => {
    const { db } = nodeDuckDB(await startBlockingDuckDB());
    TestBed.resetTestingModule().configureTestingModule({
      providers: [
        provideDuckDB({ instantiate: async () => db, bigint: 'bigint' }),
      ],
    });
    await run('CREATE TABLE ducks AS SELECT 1 AS id');
    const schema = create();
    await settled();
    expect(schema.nodes()[0].children[0].children[0].rowCount).toBe(1);
  });

  it('lists tables, views and columns, with types', async () => {
    await run(`
      CREATE TABLE orders (id INTEGER NOT NULL, amount DECIMAL(10, 2));
      INSERT INTO orders VALUES (1, 2), (2, 3);
      CREATE VIEW big AS SELECT amount FROM orders;
      CREATE SCHEMA raw; CREATE TABLE raw.trips (km DOUBLE)`);
    const schema = create();
    await settled();

    expect(outline(schema.nodes())).toEqual([
      'database memory',
      '  schema main',
      '    view big',
      '      column amount DECIMAL(10,2)',
      '    table orders',
      '      column id INTEGER',
      '      column amount DECIMAL(10,2)',
      '  schema raw',
      '    table trips',
      '      column km DOUBLE',
    ]);
    const orders = schema.nodes()[0].children[0].children[1];
    expect(orders.rowCount).toBe(2);
    expect(orders.children.map((column) => column.nullable)).toEqual([
      false,
      true,
    ]);
    expect(schema.completion()).toEqual({
      big: ['amount'],
      orders: ['id', 'amount'],
      raw: { trips: ['km'] },
    });
  });

  it('leaves out what ngx-duckkit keeps for itself', async () => {
    await run(`
      CREATE TABLE loads (i INTEGER);
      CREATE SCHEMA ngx_duckkit; CREATE TABLE ngx_duckkit.loads (name VARCHAR)`);
    const schema = create();
    await settled();
    expect(outline(schema.nodes())).toEqual([
      'database memory',
      '  schema main',
      '    table loads',
      '      column i INTEGER',
    ]);
  });

  it('leaves out the tables of components, which have no name to write', async () => {
    await run('CREATE TEMP TABLE ducks AS SELECT 1 AS id');
    const [table, view] = [false, true].map((view) =>
      TestBed.runInInjectionContext(() =>
        tableResource(({ sql }) => sql`FROM ducks`, { view }),
      ),
    );
    await settled();
    expect([table.hasValue(), view.hasValue()]).toEqual([true, true]);
    const schema = create();
    await settled();
    expect(outline(schema.nodes())).toEqual([
      'database temp',
      '  schema main',
      '    table ducks',
      '      column id INTEGER',
    ]);
  });

  it('sees changes after reload(), and keeps what it had until then', async () => {
    await run('CREATE TABLE a (i INTEGER)');
    const schema = create();
    await settled();
    await run('CREATE TABLE b (i INTEGER)');
    schema.reload();
    expect(schema.nodes()[0].children[0].children).toHaveLength(1);
    await settled();
    expect(schema.nodes()[0].children[0].children).toHaveLength(2);
  });

  describe('follows by itself', () => {
    /** The names of the tables, and how often it has read them. */
    async function follow() {
      const { db, calls } = nodeDuckDB(await startBlockingDuckDB());
      const holds: Promise<void>[] = [];
      const connect = db.connect.bind(db);
      db.connect = async () => {
        const connection = await connect();
        const query = connection.query.bind(connection);
        connection.query = async (text: string) => {
          const result = await query(text);
          // It has read the tables, but nobody knows yet.
          if (text.includes('duckdb_tables()')) await holds.shift();
          return result;
        };
        return connection;
      };
      const source = async () => ({
        data: new TextEncoder().encode('a\n1\n2'),
        format: 'csv' as const,
      });
      TestBed.resetTestingModule().configureTestingModule({
        providers: [
          provideDuckDB({
            instantiate: async () => db,
            tables: { ponds: source },
          }),
        ],
      });
      const schema = create();
      const tables = () =>
        schema.nodes()[0]?.children[0].children.map(({ name }) => name) ?? [];
      const reads = () =>
        calls.queries.filter((it) => it.includes('duckdb_tables()')).length;
      return {
        ...{ schema, tables, reads, holds },
        duckdb: TestBed.inject(DuckDB),
      };
    }

    it('queries with changes, also those that create and drop a table', async () => {
      const { duckdb, tables, reads } = await follow();
      await settled();
      expect(tables()).toEqual(['ponds']);
      expect(reads()).toBe(1);

      await duckdb.exec(sql`CREATE TABLE ducks (i INTEGER)`, {
        changes: ['ducks'],
      });
      await settled();
      expect(tables()).toEqual(['ducks', 'ponds']);
      await duckdb.exec(sql`DROP TABLE ducks`, { changes: ['ducks'] });
      await settled();
      expect(tables()).toEqual(['ponds']);
      // Its own query is no change.
      expect(reads()).toBe(3);
    });

    it('refresh(), for the number of rows', async () => {
      const { duckdb, schema, reads } = await follow();
      await duckdb.exec(sql`DELETE FROM ponds`);
      await settled();
      await duckdb.refresh('ponds');
      await settled();
      expect(schema.nodes()[0].children[0].children[0].rowCount).toBe(2);
      expect(reads()).toBe(2);
    });

    it('a change of which nobody knows the tables', async () => {
      const { duckdb, tables, reads } = await follow();
      await settled();
      const end = duckdb.beginChange();
      await duckdb.exec(sql`CREATE TABLE ducks (i INTEGER)`);
      await settled();
      expect(reads()).toBe(1);
      end(true);
      await settled();
      expect(tables()).toEqual(['ducks', 'ponds']);
    });

    it('not a write without changes, nor one that fails', async () => {
      const { duckdb, tables, reads } = await follow();
      await settled();
      await duckdb.exec(sql`CREATE TABLE ducks (i INTEGER)`);
      await expect(
        duckdb.exec(sql`DROP TABLE nowhere`, { changes: ['nowhere'] }),
      ).rejects.toThrow('nowhere');
      await settled();
      expect(tables()).toEqual(['ponds']);
      expect(reads()).toBe(1);
    });

    it('with one more read, all that changes during a read', async () => {
      const { duckdb, tables, reads, holds } = await follow();
      let release!: () => void;
      holds.push(new Promise((resolve) => (release = resolve)));
      TestBed.tick();
      await vi.waitFor(() => expect(reads()).toBe(1), 20_000);
      // On another connection, as the SQL editor does, so these need not wait for it.
      const connection = await (await duckdb.database()).connect();
      for (const name of ['a', 'b', 'c']) {
        const end = duckdb.beginChange();
        await connection.query(`CREATE TABLE ${name} (i INTEGER)`);
        end(true);
        TestBed.tick();
      }
      release();
      await settled();
      expect(tables()).toEqual(['a', 'b', 'c', 'ponds']);
      expect(reads()).toBe(2);
      await connection.close();
    });
  });

  it('gives paths that name the node in SQL, however it is called', async () => {
    await run(`CREATE TABLE "my ""odd"".table" AS SELECT 7 AS n`);
    const schema = create();
    await settled();
    const table = schema.nodes()[0].children[0].children[0];
    const rows = await TestBed.inject(DuckDB).query(
      sql`FROM ${sqlIdentifier(...table.path)}`,
    );
    expect(rows).toEqual([{ n: 7 }]);
    expect(schema.completion()).toEqual({ 'my "odd"\\.table': ['n'] });
  });

  it('suggests names that work in SQL, for attached databases too', async () => {
    await run(`
      CREATE TABLE near AS SELECT 1 AS n;
      ATTACH ':memory:' AS other; CREATE TABLE other.far AS SELECT 2 AS n`);
    const schema = create();
    await settled();
    expect(schema.completion()).toEqual({
      near: ['n'],
      other: { far: ['n'] },
    });
    await run('DETACH other');
  });

  it('reads the database again when DuckDB has started again', async () => {
    const status = signal('ready');
    const query = vi.fn(async () => []);
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [{ provide: DuckDB, useValue: fake(status, query) }],
    });
    create();
    await settled();
    expect(query).toHaveBeenCalledTimes(1);

    for (const next of ['error', 'loading']) {
      status.set(next);
      await settled();
    }
    // Not before: that would start a worker that keeps failing over and over.
    expect(query).toHaveBeenCalledTimes(1);
    status.set('ready');
    await settled();
    expect(query).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['after it was ready', 'ready'],
    ['before it was ever ready', 'loading'],
  ])(
    'reads it again when a query restarts DuckDB at once, %s',
    async (_, first) => {
      const status = signal(first);
      const query = vi.fn(async () => []);
      if (first === 'loading') {
        query.mockRejectedValueOnce(new Error('did not start'));
      }
      TestBed.resetTestingModule();
      TestBed.configureTestingModule({
        providers: [{ provide: DuckDB, useValue: fake(status, query) }],
      });
      const schema = create();
      await settled();
      expect(query).toHaveBeenCalledTimes(1);

      // No effect runs in between, so none sees the error.
      status.set('error');
      status.set('loading');
      await settled();
      expect(query).toHaveBeenCalledTimes(1);
      status.set('ready');
      await settled();
      expect(query).toHaveBeenCalledTimes(2);
      expect(schema.error()).toBeUndefined();
    },
  );

  it('reads the database once when it starts without failing', async () => {
    const status = signal('idle');
    const query = vi.fn(async () => []);
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [{ provide: DuckDB, useValue: fake(status, query) }],
    });
    create();
    for (const next of ['loading', 'ready']) {
      status.set(next);
      await settled();
    }
    expect(query).toHaveBeenCalledTimes(1);
  });

  it('reloads when sessions advances while status stays ready', async () => {
    const status = signal('ready');
    const sessions = signal(1);
    const query = vi.fn(async () => []);
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        { provide: DuckDB, useValue: { ...fake(status, query), sessions } },
      ],
    });
    create();
    await settled();
    expect(query).toHaveBeenCalledTimes(1);

    sessions.set(2);
    await settled();
    expect(query).toHaveBeenCalledTimes(2);
  });

  it('reloads when sessions advances before the first effect flush', async () => {
    const status = signal('ready');
    const sessions = signal(1);
    const query = vi.fn(async () => []);
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        { provide: DuckDB, useValue: { ...fake(status, query), sessions } },
      ],
    });
    create();
    sessions.set(2);
    await settled();
    expect(query).toHaveBeenCalledTimes(2);
  });

  it('reloads when sessions advances before status first becomes ready', async () => {
    const status = signal('loading');
    const sessions = signal(0);
    const query = vi.fn(async () => []);
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        { provide: DuckDB, useValue: { ...fake(status, query), sessions } },
      ],
    });
    create();
    await settled();
    expect(query).toHaveBeenCalledTimes(1);

    sessions.set(2);
    status.set('ready');
    await settled();
    expect(query).toHaveBeenCalledTimes(2);
  });

  it('reads from runner when open, falls back to DuckDB before, and keeps previous nodes while reloading', async () => {
    const duckdb = TestBed.inject(DuckDB);
    await run('CREATE TABLE base (id INTEGER)');
    const tempRow = {
      database: 'temp',
      current_database: 'memory',
      schema: 'main',
      table: 'scratch',
      kind: 'table' as const,
      row_count: 1,
      column: 'v',
      data_type: 'INTEGER',
      nullable: true,
    };
    let open = false;
    const readSchema = vi.fn(async () => (open ? [tempRow] : undefined));
    const schema = TestBed.runInInjectionContext(() =>
      databaseSchema({ runner: { readSchema } }),
    );
    await settled();
    expect(readSchema).toHaveBeenCalledTimes(1);
    expect(outline(schema.nodes())).toContain('    table base');

    open = true;
    duckdb.notifyChanged();
    await settled();
    expect(readSchema).toHaveBeenCalledTimes(2);
    expect(outline(schema.nodes())).toContain('    table scratch');
    expect(schema.completion()).toEqual({
      scratch: ['v'],
      temp: { scratch: ['v'] },
    });

    // Previous nodes stay while reloading.
    let done!: () => void;
    readSchema.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          done = () => resolve([tempRow]);
        }),
    );
    schema.reload();
    TestBed.tick();
    expect(schema.isLoading()).toBe(true);
    expect(outline(schema.nodes())).toContain('    table scratch');
    done();
    await settled();
    expect(schema.isLoading()).toBe(false);
  });

  it('needs an injection context, or an injector', () => {
    expect(() => databaseSchema()).toThrow(/injection context/);
  });
});
