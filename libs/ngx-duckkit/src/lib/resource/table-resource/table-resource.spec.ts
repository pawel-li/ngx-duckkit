import {
  ApplicationRef,
  Component,
  EnvironmentInjector,
  Injector,
  NgZone,
  PLATFORM_ID,
  Resource,
  createEnvironmentInjector,
  input,
  resource,
  signal,
} from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { nodeDuckDB, startBlockingDuckDB } from '../../../testing/node-duckdb';
import { sql, toSqlQuery } from '../../core/sql/sql';
import { SqlQuery } from '../../core/sql/types';
import { DuckDB, provideDuckDB } from '../../database/duckdb/duckdb';
import { SqlQueryError } from '../../database/errors/errors';
import { sqlResource } from '../sql-resource/sql-resource';
import { tableResource } from './table-resource';
import { TableResourceOptions, TableResourceSource } from './types';

// DuckDB downloads its Parquet and JSON readers, the first time on this machine.
vi.setConfig({ testTimeout: 30_000 });

interface Order {
  id: number;
  item: string;
}

/** The component of the docs: a table of a file that people pick, and a query that reads it. */
@Component({ selector: 'lib-orders', template: '' })
class Orders {
  readonly file = input<File>();
  readonly orders = tableResource(() => this.file());
  readonly rows = sqlResource<Order>(
    ({ sql, chain }) =>
      sql`SELECT * FROM ${chain(this.orders)} ORDER BY id LIMIT 100`,
  );
}

const csv = (name: string, ...rows: string[]) =>
  new File([`id,item\n${rows.join('\n')}\n`], name);
const ducks = csv('orders.csv', '1,Teal', '2,Smew');
const geese = csv('orders.csv', '3,Brant');

/** Waits until every resource has finished loading. */
const settle = () => TestBed.inject(ApplicationRef).whenStable();
const query = <T>(text: string) =>
  TestBed.inject(DuckDB).query<T & Record<string, unknown>>(toSqlQuery(text));

describe('tableResource', () => {
  let blocking: Awaited<ReturnType<typeof startBlockingDuckDB>>;
  let db: ReturnType<typeof nodeDuckDB>['db'];
  let calls: ReturnType<typeof nodeDuckDB>['calls'];
  /** Which statements DuckDB gets only once the test calls `goOn`. */
  let hold: RegExp | undefined;
  let goOn: () => void;

  beforeAll(async () => {
    blocking = await startBlockingDuckDB();
    blocking.connect().query(`
      CREATE TABLE stock AS SELECT * FROM (VALUES (1, 'Teal'), (2, 'Smew')) t(id, item)`);
  });

  beforeEach(() => {
    ({ db, calls } = nodeDuckDB(blocking));
    hold = undefined;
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
    goOn = () => undefined;
    TestBed.configureTestingModule({
      providers: [provideDuckDB({ instantiate: async () => db })],
    });
  });

  /** An injector to destroy, as that of a component. */
  const open = () =>
    createEnvironmentInjector([], TestBed.inject(EnvironmentInjector));
  const create = (
    source: TableResourceSource,
    options: TableResourceOptions = {},
  ) => {
    const injector = options.injector ?? open();
    const table = tableResource(source, { ...options, injector });
    const rows = sqlResource<Order>(
      ({ sql, chain }) => sql`SELECT * FROM ${chain(table)} ORDER BY id`,
      { injector },
    );
    return {
      table,
      rows,
      destroy: () =>
        TestBed.runInInjectionContext(() =>
          (injector as EnvironmentInjector).destroy(),
        ),
    };
  };

  /** What `tableResource()` has made in DuckDB and not dropped. */
  const left = async () => {
    const made = await query<{ name: string }>(`
      SELECT table_name AS name FROM duckdb_tables() WHERE temporary
      UNION ALL SELECT view_name FROM duckdb_views() WHERE temporary AND NOT internal`);
    return { tables: made.length, files: calls.files.size };
  };
  const NOTHING = { tables: 0, files: 0 };
  const creates = () =>
    [...calls.queries, ...calls.prepared.map(({ text }) => text)].filter(
      (text) => text.startsWith('CREATE TEMP'),
    );
  /** Waits until a statement is held. */
  const held = (pattern: RegExp) => {
    hold = pattern;
    const nothing = goOn;
    return () => vi.waitUntil(() => goOn !== nothing);
  };

  it('has a table of a file for as long as the component lives', async () => {
    const fixture = TestBed.createComponent(Orders);
    const { orders, rows } = fixture.componentInstance;
    await fixture.whenStable();
    expect([orders.status(), rows.status()]).toEqual(['idle', 'idle']);
    expect(orders.value()).toBeUndefined();
    // Without a file there is nothing to start DuckDB for.
    expect(TestBed.inject(DuckDB).status()).toBe('idle');

    fixture.componentRef.setInput('file', ducks);
    await fixture.whenStable();
    expect(rows.value()).toEqual([
      { id: 1, item: 'Teal' },
      { id: 2, item: 'Smew' },
    ]);
    expect(orders.hasValue() && orders.value().text).toMatch(
      /^"ngx-duckkit-\w+"$/,
    );
    // The file is in the table now.
    expect(await left()).toEqual({ tables: 1, files: 0 });

    fixture.destroy();
    expect(await left()).toEqual(NOTHING);
  });

  it('keeps the types that the values of a query have', async () => {
    const { table } = create(
      () => sql`SELECT ${1} AS number, ${new Uint8Array([1])} AS bytes`,
    );
    await settle();

    await expect(
      TestBed.inject(DuckDB).query(
        sql`SELECT typeof(number) AS number, typeof(bytes) AS bytes FROM ${table.value()}`,
      ),
    ).resolves.toEqual([{ number: 'INTEGER', bytes: 'BLOB' }]);
  });

  it('makes a table of the rows of a query, with its values and in its order', async () => {
    const first = signal(1);
    const { table, rows, destroy } = create(
      ({ sql }) => sql`
        SELECT id, item || ${' duck'} AS item FROM stock WHERE id >= ${first()}
        ORDER BY id DESC -- the last one first`,
    );
    await settle();
    expect(rows.value()).toEqual([
      { id: 1, item: 'Teal duck' },
      { id: 2, item: 'Smew duck' },
    ]);
    const before = table.value()?.text;
    expect(await query(`FROM ${before}`)).toEqual([
      { id: 2, item: 'Smew duck' },
      { id: 1, item: 'Teal duck' },
    ]);

    first.set(2);
    await settle();
    expect(rows.value()).toEqual([{ id: 2, item: 'Smew duck' }]);
    // With another name, so that the queries on it run again.
    expect(table.value()?.text).not.toBe(before);
    expect(await left()).toEqual({ tables: 1, files: 0 });
    destroy();
    expect(await left()).toEqual(NOTHING);
  });

  it('takes a query that ends with a semicolon', async () => {
    const { rows } = create(() => toSqlQuery('FROM stock;\n'));
    await settle();
    expect(rows.value()).toHaveLength(2);
  });

  it('leaves the table as it is while the file, or the query, is the same', async () => {
    const minimum = signal(0.5);
    const file = signal(ducks);
    let runs = 0;
    const one = create(() => {
      runs++;
      // Reads something that does not matter for the file.
      return minimum() ? file() : undefined;
    });
    const two = create(
      ({ sql }) => sql`FROM stock WHERE id > ${Math.floor(minimum())}`,
    );
    await settle();
    const names = [one.table.value(), two.table.value()];
    // Not for the status of DuckDB, which has changed twice.
    expect(runs).toBe(1);
    minimum.set(0.75);
    await settle();
    expect([one.table.value(), two.table.value()]).toEqual(names);
    expect(creates()).toHaveLength(2);
    expect(runs).toBe(2);
  });

  it.each(['csv', 'tsv', 'parquet', 'json', 'jsonl', 'ndjson'] as const)(
    'reads .%s files, as a table and as a view',
    async (extension) => {
      const file = await TestBed.inject(DuckDB).toFile(
        sql`SELECT id::INTEGER AS id, item FROM stock ORDER BY id`,
        `Stock.${extension.toUpperCase()}`,
      );
      const unnamed = new File([file], 'stock');
      const all = [
        create(() => file),
        create(() => file, { view: true }),
        create(() => unnamed, { format: extension }),
      ];
      await settle();
      for (const { table, rows, destroy } of all) {
        expect(table.error()).toBeUndefined();
        expect(rows.value()).toEqual([
          { id: 1, item: 'Teal' },
          { id: 2, item: 'Smew' },
        ]);
        destroy();
      }
      expect(await left()).toEqual(NOTHING);
    },
  );

  describe('of what was there', () => {
    it('drops the table when the source gives nothing any more', async () => {
      const file = signal<File | null>(ducks);
      const { table, rows } = create(() => file());
      await settle();
      expect(rows.value()).toHaveLength(2);
      file.set(null);
      await settle();
      expect([table.status(), rows.status()]).toEqual(['idle', 'idle']);
      expect(await left()).toEqual(NOTHING);

      file.set(geese);
      await settle();
      expect(rows.value()).toEqual([{ id: 3, item: 'Brant' }]);
    });

    it('drops the table when its source fails', async () => {
      const file = signal<File | undefined>(ducks);
      const { table, rows } = create(() => {
        if (!file()) throw new Error('No file.');
        return file();
      });
      await settle();
      file.set(undefined);
      await settle();
      expect(table.error()?.message).toBe('No file.');
      expect(rows.status()).toBe('error');
      expect(await left()).toEqual(NOTHING);
    });

    it('drops the old table before it makes the new one', async () => {
      const file = signal(ducks);
      create(() => file());
      await settle();
      const from = calls.queries.length;
      file.set(geese);
      await settle();
      const statements = calls.queries
        .slice(from)
        .map((text) => text.split(' ')[0]);
      // Both at once would take memory that the browser never gets back.
      expect(statements).toEqual(['DROP', 'CREATE', 'SELECT']);
      expect(await left()).toEqual({ tables: 1, files: 0 });
    });

    it('is there for the queries that were called before the component went', async () => {
      const { table, destroy } = create(() => ducks);
      await settle();
      const rows = query(
        `SELECT count(*)::INTEGER AS n FROM ${table.value()?.text}`,
      );
      destroy();
      expect(await rows).toEqual([{ n: 2 }]);
      expect(await left()).toEqual(NOTHING);
    });

    it('drops nothing that DuckDB no longer has, and says nothing of it', async () => {
      const { table, destroy } = create(() => ducks);
      await settle();
      await query(`DROP TABLE ${table.value()?.text}`);
      destroy();
      expect(await left()).toEqual(NOTHING);
    });
  });

  describe('that is still being made', () => {
    it('leaves neither a table nor a file when the component goes', async () => {
      const making = held(/^CREATE TEMP/);
      const { destroy } = create(() => ducks);
      TestBed.tick();
      await making();
      expect(calls.files.size).toBe(1);
      destroy();
      // DuckDB cannot stop, and makes it now.
      goOn();
      expect(await left()).toEqual(NOTHING);
      expect(creates()).toHaveLength(1);
    });

    it('leaves no file of a view either', async () => {
      const making = held(/^CREATE TEMP VIEW/);
      const { destroy } = create(() => ducks, { view: true });
      TestBed.tick();
      await making();
      destroy();
      goOn();
      expect(await left()).toEqual(NOTHING);
    });

    it('never makes one that still waits for its turn', async () => {
      const running = held(/^SELECT 1/);
      const slow = query('SELECT 1 AS one');
      await running();
      const { destroy } = create(() => ducks);
      TestBed.tick();
      await new Promise((resolve) => setTimeout(resolve));
      destroy();
      goOn();
      await slow;
      expect(await left()).toEqual(NOTHING);
      expect(creates()).toEqual([]);
    });

    it('never makes one when the component goes before DuckDB has started', async () => {
      const { destroy } = create(() => ducks);
      TestBed.tick();
      expect(TestBed.inject(DuckDB).status()).toBe('loading');
      destroy();
      expect(await left()).toEqual(NOTHING);
      expect(creates()).toEqual([]);
    });

    it('gives the table of the last file, when another one was picked meanwhile', async () => {
      const making = held(/^CREATE TEMP/);
      const file = signal(ducks);
      const { table, rows } = create(() => file());
      TestBed.tick();
      await making();
      hold = undefined;
      const errors: unknown[] = [];
      file.set(geese);
      TestBed.tick();
      expect(table.status()).toBe('loading');
      errors.push(table.error(), rows.error());
      goOn();
      await settle();
      expect(rows.value()).toEqual([{ id: 3, item: 'Brant' }]);
      expect(errors).toEqual([undefined, undefined]);
      expect(creates()).toHaveLength(2);
      expect(await left()).toEqual({ tables: 1, files: 0 });
    });
  });

  it('keeps those of two components apart, also of files with the same name', async () => {
    const [one, two] = [ducks, geese].map((file) => {
      const fixture = TestBed.createComponent(Orders);
      fixture.componentRef.setInput('file', file);
      return fixture;
    });
    await settle();
    const items = (fixture: typeof one) =>
      fixture.componentInstance.rows.value()?.map(({ item }) => item);
    expect(items(one)).toEqual(['Teal', 'Smew']);
    expect(items(two)).toEqual(['Brant']);

    one.destroy();
    expect(await left()).toEqual({ tables: 1, files: 0 });
    two.componentInstance.rows.reload();
    await settle();
    expect(items(two)).toEqual(['Brant']);
  });

  it('makes one of the table of another, and again when that is a new one', async () => {
    const file = signal(ducks);
    const injector = open();
    const all = tableResource(() => file(), { injector });
    const { table, rows } = create(
      ({ sql, chain }) =>
        sql`SELECT id, upper(item) AS item FROM ${chain(all)} WHERE id <> ${2}`,
      { injector },
    );
    expect(table.status()).toBe('loading');
    await settle();
    expect(rows.value()).toEqual([{ id: 1, item: 'TEAL' }]);
    file.set(geese);
    await settle();
    expect(rows.value()).toEqual([{ id: 3, item: 'BRANT' }]);
    expect(await left()).toEqual({ tables: 2, files: 0 });
    injector.destroy();
    expect(await left()).toEqual(NOTHING);
  });

  it('follows a table that its query names with table()', async () => {
    await query('CREATE TEMP TABLE pond AS SELECT 1 AS id, $$Teal$$ AS item');
    const { rows, destroy } = create(
      ({ sql, table }) => sql`FROM ${table('pond')}`,
    );
    await settle();
    expect(rows.value()).toHaveLength(1);
    await TestBed.inject(DuckDB).query(
      sql`INSERT INTO pond VALUES (${2}, ${'Smew'})`,
      { changes: ['pond'] },
    );
    await settle();
    expect(rows.value()).toHaveLength(2);
    destroy();
    await query('DROP TABLE pond');
    expect(await left()).toEqual(NOTHING);
  });

  describe('that is a view', () => {
    it('reads the file for each query, until the component goes', async () => {
      const { table, rows, destroy } = create(() => ducks, { view: true });
      await settle();
      expect(creates()).toEqual([
        expect.stringMatching(
          /^CREATE TEMP VIEW "(.+)" AS FROM read_csv\('\1'\)$/,
        ),
      ]);
      expect(rows.value()).toHaveLength(2);
      expect(await left()).toEqual({ tables: 1, files: 1 });

      const again = query(
        `SELECT max(id)::INTEGER AS id FROM ${table.value()?.text}`,
      );
      destroy();
      expect(await again).toEqual([{ id: 2 }]);
      expect(await left()).toEqual(NOTHING);
    });

    it('goes with its file when the source gives another one', async () => {
      const file = signal(ducks);
      const { rows } = create(() => file(), { view: true });
      await settle();
      file.set(geese);
      await settle();
      expect(rows.value()).toEqual([{ id: 3, item: 'Brant' }]);
      expect(await left()).toEqual({ tables: 1, files: 1 });
    });

    it('can be of a query, but not of one with values', async () => {
      const view = create(({ sql }) => sql`FROM stock WHERE id = 2`, {
        view: true,
      });
      const { table } = create(({ sql }) => sql`FROM stock WHERE id = ${2}`, {
        view: true,
      });
      await settle();
      expect(view.rows.value()).toEqual([{ id: 2, item: 'Smew' }]);
      expect(table.error()).toBeInstanceOf(TypeError);
      expect(table.error()?.message).toContain('a view of a query with values');
    });
  });

  describe('that cannot be made', () => {
    /** What the resource says, once it is done. */
    const errorOf = async (
      source: TableResourceSource,
      options?: TableResourceOptions,
    ) => {
      const { table, rows } = create(source, options);
      await settle();
      expect(table.status()).toBe('error');
      // What waits for the table has the error too.
      expect(rows.status()).toBe('error');
      expect(rows.error()?.cause).toBe(table.error());
      return table.error();
    };

    /** DuckDB takes the first rows to tell that `id` is a number. */
    const late = new File(
      [`id,item\n${'1,Teal\n'.repeat(30_000)}x,Smew\n`],
      'late.csv',
    );
    const cut = new File(['[{"id": 1}, {"id": '], 'cut.json');

    it('says what is wrong with a file, and leaves nothing behind', async () => {
      const error = await errorOf(() => late);
      expect(error).toBeInstanceOf(SqlQueryError);
      expect(error).toMatchObject({ kind: 'Conversion' });
      for (const options of [{}, { view: true }])
        expect(await errorOf(() => cut, options)).toMatchObject({
          name: 'SqlQueryError',
          kind: 'Invalid Input',
        });
      expect(await left()).toEqual(NOTHING);
    });

    it('has the query say what is wrong further down in the file of a view', async () => {
      const { table, rows } = create(() => late, { view: true });
      await settle();
      expect(table.hasValue()).toBe(true);
      expect(rows.error()).toMatchObject({ kind: 'Conversion' });
    });

    it('marks what is wrong in the query as it was written', async () => {
      const error = await errorOf(
        ({ sql }) => sql`SELECT itm FROM stock WHERE id = ${1}`,
      );
      expect(error).toMatchObject({
        name: 'SqlQueryError',
        query: { text: 'SELECT itm FROM stock WHERE id = ?', params: [1] },
        position: 7,
        candidates: ['item', 'id'],
      });
    });

    it('refuses an empty file, and one of an unknown kind, without DuckDB', async () => {
      const empty = await errorOf(() => new File([], 'orders.csv'));
      expect(empty?.message).toBe(
        '[ngx-duckkit] tableResource() cannot read "orders.csv": the file is empty.',
      );
      const unknown = await errorOf(() => new File(['a'], 'orders.xlsx'));
      expect(unknown?.message).toBe(
        '[ngx-duckkit] tableResource() cannot read "orders.xlsx": its extension is none of csv, tsv, parquet, json, jsonl, ndjson. Give the format with { format }.',
      );
      expect(TestBed.inject(DuckDB).status()).toBe('idle');
    });

    it('is made with the next file', async () => {
      const file = signal(late);
      const { table, rows } = create(() => file());
      await settle();
      expect(table.status()).toBe('error');
      file.set(ducks);
      await settle();
      expect(table.error()).toBeUndefined();
      expect(rows.value()).toHaveLength(2);
      expect(await left()).toEqual({ tables: 1, files: 0 });
    });
  });

  describe('reload()', () => {
    it('makes the table again after an error', async () => {
      const { table, rows } = create(({ sql }) => sql`FROM later`);
      await settle();
      expect(table.status()).toBe('error');
      await query('CREATE TEMP TABLE later AS FROM stock');
      expect(table.reload()).toBe(true);
      expect(table.status()).toBe('loading');
      await settle();
      expect(rows.value()).toHaveLength(2);
    });

    it('has the queries wait for the new table, and drops the old one', async () => {
      await query('CREATE TEMP TABLE pond AS FROM stock');
      const { table, rows } = create(({ sql }) => sql`FROM pond`);
      await settle();
      const before = table.value();
      await query('DELETE FROM pond WHERE id = 1');
      expect(table.reload()).toBe(true);
      expect([table.value(), rows.value()]).toEqual([undefined, undefined]);
      await settle();
      expect(rows.value()).toEqual([{ id: 2, item: 'Smew' }]);
      expect(table.value()).not.toEqual(before);
      // One of them is the pond.
      expect(await left()).toEqual({ tables: 2, files: 0 });
    });

    it('does nothing while there is nothing to make, or it is being made', async () => {
      const file = signal<File | undefined>(undefined);
      const { table } = create(() => file());
      TestBed.tick();
      expect(table.reload()).toBe(false);
      file.set(ducks);
      TestBed.tick();
      expect(table.reload()).toBe(false);
      await settle();
      expect(creates()).toHaveLength(1);
    });

    it('asks a source again that has thrown', async () => {
      let ready = false;
      const { table } = create(() => {
        if (!ready) throw new Error('Not yet.');
        return ducks;
      });
      await settle();
      expect(table.status()).toBe('error');
      ready = true;
      expect(table.reload()).toBe(true);
      await settle();
      expect(table.hasValue()).toBe(true);
    });
  });

  describe('without DuckDB', () => {
    it('does not start it to drop nothing', async () => {
      const { table, destroy } = create(() => undefined);
      await settle();
      destroy();
      await new Promise((resolve) => setTimeout(resolve));
      expect(table.status()).toBe('idle');
      expect(TestBed.inject(DuckDB).status()).toBe('idle');
    });

    /** `DuckDB` in an injector of its own, as that of a route. */
    const route = () => {
      const injector = createEnvironmentInjector(
        [provideDuckDB({ instantiate: async () => db })],
        TestBed.inject(EnvironmentInjector),
      );
      return { injector, duckdb: injector.get(DuckDB) };
    };

    it.each([
      { view: false, was: 0 },
      { view: true, was: 1 },
    ])(
      'leaves no file when that was destroyed first, with view: $view',
      async ({ view, was }) => {
        const { injector, duckdb } = route();
        // A component outside of the route has a table there.
        const outside = createEnvironmentInjector(
          [{ provide: DuckDB, useValue: duckdb }],
          TestBed.inject(EnvironmentInjector),
        );
        const table = tableResource(() => ducks, { view, injector: outside });
        await settle();
        expect(table.hasValue()).toBe(true);
        expect(calls.files.size).toBe(was);

        injector.destroy();
        outside.destroy();
        await vi.waitUntil(() => calls.closedConnections === 1);
        // The database is from `instantiate`, and goes on without us.
        await vi.waitFor(() => expect(calls.files.size).toBe(0));
        const other = await db.connect();
        expect((await other.query('SELECT 1')).numRows).toBe(1);
      },
    );

    it('skips creating a view and drops the file when destroyed while registering the file handle', async () => {
      let finishRegister!: () => void;
      let registered = false;
      const register = db.registerFileHandle.bind(db);
      db.registerFileHandle = async (name, handle, protocol, directIO) => {
        await new Promise<void>((resolve) => (finishRegister = resolve));
        await register(name, handle, protocol, directIO);
        registered = true;
      };
      const { table, destroy } = create(() => ducks, { view: true });
      await vi.waitUntil(() => finishRegister !== undefined);
      destroy();
      finishRegister();
      await vi.waitUntil(() => registered);
      await settle();
      await new Promise((resolve) => setTimeout(resolve));
      expect(table.status()).not.toBe('resolved');
      expect(creates()).toEqual([]);
      expect(calls.files.size).toBe(0);
    });

    it('drops the view file when drop() and injector destroy() race with CREATE TEMP VIEW', async () => {
      const { injector, duckdb } = route();
      const outside = createEnvironmentInjector(
        [{ provide: DuckDB, useValue: duckdb }],
        TestBed.inject(EnvironmentInjector),
      );
      const creating = held(/^CREATE TEMP VIEW/);
      const table = tableResource(() => ducks, {
        view: true,
        injector: outside,
      });
      await creating();
      expect(calls.files.size).toBe(1);

      outside.destroy();
      injector.destroy();
      goOn();
      await vi.waitFor(() => expect(calls.files.size).toBe(0));
      expect(table.hasValue()).toBe(false);
    });

    it('sends nothing to the connection once that is closed', async () => {
      const { injector, duckdb } = route();
      const outside = createEnvironmentInjector(
        [{ provide: DuckDB, useValue: duckdb }],
        TestBed.inject(EnvironmentInjector),
      );
      const file = signal(ducks);
      tableResource(() => file(), { injector: outside });
      await settle();

      const running = held(/^SELECT 1/);
      const slow = duckdb.query(sql`SELECT 1 AS one`).catch(() => undefined);
      await running();
      // Two more wait for their turn: the old table is to go, and the new one to be made.
      const from = calls.queries.length;
      file.set(geese);
      TestBed.tick();
      await new Promise((resolve) => setTimeout(resolve));
      injector.destroy();
      goOn();
      await slow;
      await new Promise((resolve) => setTimeout(resolve));
      expect(calls.queries.slice(from)).toEqual(['SELECT 1 AS one']);
      expect(calls.files.size).toBe(0);
    });

    it('stays idle on the server', async () => {
      TestBed.overrideProvider(PLATFORM_ID, { useValue: 'server' });
      const { table, rows, destroy } = create(() => ducks);
      await settle();
      expect([table.status(), rows.status()]).toEqual(['idle', 'idle']);
      destroy();
      expect(TestBed.inject(DuckDB).status()).toBe('idle');
    });
  });

  it('must be called where inject() works, or with an injector', () => {
    expect(() => tableResource(() => undefined)).toThrow(
      'tableResource() can only be used within an injection context',
    );
  });

  it('has no need for change detection when it drops', async () => {
    // zone.js is not installed: AsyncLocalStorage follows a promise as it does.
    const { AsyncLocalStorage } =
      globalThis.process.getBuiltinModule('async_hooks');
    const zone = new AsyncLocalStorage<string>();
    vi.spyOn(TestBed.inject(NgZone), 'runOutsideAngular').mockImplementation(
      (task) => zone.run('outside', task),
    );
    const dropped: unknown[] = [];
    const { dropFile } = db;
    db.dropFile = (name) => {
      dropped.push(zone.getStore());
      return dropFile(name);
    };
    const { destroy } = create(() => ducks, { view: true });
    await settle();
    destroy();
    expect(await left()).toEqual(NOTHING);
    expect(dropped).toEqual(['outside']);
  });

  it('is a read-only resource of a query', () => {
    const { table } = create(() => undefined);
    expectTypeOf(table).toExtend<Resource<SqlQuery | undefined>>();
    expectTypeOf(table.value()).toEqualTypeOf<SqlQuery | undefined>();
    expectTypeOf(table).not.toHaveProperty('set');
    expectTypeOf(table).not.toHaveProperty('destroy');
    // It takes no text, as someone may have pasted values into it.
    expectTypeOf(() => 'FROM stock').not.toExtend<TableResourceSource>();
    // Any resource can say which file.
    const picked = resource({
      loader: async () => ducks,
      injector: TestBed.inject(Injector),
    });
    expectTypeOf(() => picked.value()).toExtend<TableResourceSource>();
  });

  it('reloads when a schema-qualified table named with table() changes', async () => {
    const duckdb = TestBed.inject(DuckDB);
    await duckdb.exec(
      sql`CREATE SCHEMA IF NOT EXISTS analytics; CREATE OR REPLACE TABLE analytics.orders AS SELECT 1 AS id`,
    );
    const { table, rows } = create(
      ({ sql, table }) => sql`FROM ${table('analytics', 'orders')} ORDER BY id`,
    );
    await settle();
    expect(table.hasValue()).toBe(true);
    expect(rows.value()).toEqual([{ id: 1 }]);

    await duckdb.exec(sql`INSERT INTO analytics.orders VALUES (2)`, {
      changes: [['analytics', 'orders']],
    });
    await settle();
    expect(rows.value()).toEqual([{ id: 1 }, { id: 2 }]);
  });
});
