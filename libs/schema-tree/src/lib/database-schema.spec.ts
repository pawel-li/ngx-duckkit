import { ApplicationRef, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { nodeDuckDB, startBlockingDuckDB } from '@ngx-duckkit/testing';
import { DuckDB, provideDuckDB, sql, sqlIdentifier } from 'ngx-duckkit';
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
      providers: [{ provide: DuckDB, useValue: { status, query } }],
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
        providers: [{ provide: DuckDB, useValue: { status, query } }],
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
      providers: [{ provide: DuckDB, useValue: { status, query } }],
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
      providers: [{ provide: DuckDB, useValue: { status, sessions, query } }],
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
      providers: [{ provide: DuckDB, useValue: { status, sessions, query } }],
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
      providers: [{ provide: DuckDB, useValue: { status, sessions, query } }],
    });
    create();
    await settled();
    expect(query).toHaveBeenCalledTimes(1);

    sessions.set(2);
    status.set('ready');
    await settled();
    expect(query).toHaveBeenCalledTimes(2);
  });

  it('needs an injection context, or an injector', () => {
    expect(() => databaseSchema()).toThrow(/injection context/);
  });
});
