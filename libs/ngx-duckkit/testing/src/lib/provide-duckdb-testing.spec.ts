import {
  ApplicationRef,
  Component,
  createEnvironmentInjector,
  EnvironmentInjector,
  InjectionToken,
  inject,
  signal,
} from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { DuckDB, sql, SqlQueryError, sqlResource } from 'ngx-duckkit';
import { provideDuckDBTesting } from './provide-duckdb-testing';

// The first test starts DuckDB, which takes seconds on a busy machine.
vi.setConfig({ testTimeout: 30_000 });

interface Order {
  id: number;
  region: string;
}

@Component({
  selector: 'lib-orders',
  template: `@for (order of orders.value(); track order.id) {
    <li>{{ order.id }}</li>
  }`,
})
class Orders {
  readonly region = signal('EMEA');
  readonly orders = sqlResource<Order>(
    ({ sql }) =>
      sql`SELECT * FROM orders WHERE region = ${this.region()} ORDER BY id`,
  );
}

const createOrders = `CREATE TABLE orders AS
  FROM (VALUES (1, 'EMEA'), (2, 'APAC'), (3, 'EMEA')) t(id, region)`;
const tables = sql`SELECT table_name FROM duckdb_tables()`;

/** The `DuckDB` of a new injector. */
function setup(options?: Parameters<typeof provideDuckDBTesting>[0]): DuckDB {
  TestBed.configureTestingModule({
    providers: [provideDuckDBTesting(options)],
  });
  return TestBed.inject(DuckDB);
}

describe('provideDuckDBTesting', () => {
  it('runs the queries of a component, again when a signal changes', async () => {
    setup({ init: ({ connection }) => connection.query(createOrders) });
    const fixture = TestBed.createComponent(Orders);
    const items = () =>
      Array.from(
        (fixture.nativeElement as HTMLElement).querySelectorAll('li'),
        (item) => item.textContent,
      );

    await fixture.whenStable();
    expect(items()).toEqual(['1', '3']);

    fixture.componentInstance.region.set('APAC');
    await fixture.whenStable();
    expect(items()).toEqual(['2']);
  });

  it('settles a resource with ApplicationRef.whenStable()', async () => {
    setup({ init: ({ connection }) => connection.query(createOrders) });
    const count = TestBed.runInInjectionContext(() =>
      sqlResource<{ n: number }>(sql`SELECT count(*) AS n FROM orders`),
    );
    await TestBed.inject(ApplicationRef).whenStable();
    expect(count.value()).toEqual([{ n: 3 }]);
  });

  it('gives errors as the browser does', async () => {
    const error = await setup()
      .query(sql`SELECT * FROM nothing`)
      .catch((error: unknown) => error);
    expect(error).toBeInstanceOf(SqlQueryError);
    expect((error as SqlQueryError).message).toContain('nothing');
  });

  it('passes bigint on, and runs init in an injection context', async () => {
    const TABLE = new InjectionToken('TABLE', { factory: () => 'numbers' });
    const duckdb = setup({
      bigint: 'bigint',
      init: ({ connection }) =>
        connection.query(`CREATE TABLE ${inject(TABLE)} AS SELECT 1::BIGINT n`),
    });
    expect(await duckdb.query(sql`FROM numbers`)).toEqual([{ n: 1n }]);
  });

  describe('isolation', () => {
    const settings = sql`SELECT name, value FROM duckdb_settings() ORDER BY name`;
    let fresh: unknown;

    it('is given a database that a test fills and configures', async () => {
      const duckdb = setup();
      fresh = await duckdb.query(settings);
      await duckdb.query(sql`CREATE TABLE leak AS SELECT 1 AS id`);
      await duckdb.query(sql`CREATE TEMP TABLE temporary AS SELECT 1 AS id`);
      await duckdb.query(sql`CREATE SCHEMA other`);
      await duckdb.query(sql`SET GLOBAL default_null_order = 'nulls_first'`);
      await duckdb.query(sql`SET threads = 1`);
      const db = await duckdb.database();
      await db.registerFileText('leak.csv', 'id\n1');
      expect(await duckdb.query(sql`FROM 'leak.csv'`)).toEqual([{ id: 1 }]);
    });

    it('leaves none of it to the next test', async () => {
      const duckdb = setup();
      expect(await duckdb.query(tables)).toEqual([]);
      expect(
        await duckdb.query(
          sql`SELECT * FROM duckdb_schemas() WHERE schema_name = 'other'`,
        ),
      ).toEqual([]);
      expect(await duckdb.query(settings)).toEqual(fresh);
      await expect(duckdb.query(sql`FROM 'leak.csv'`)).rejects.toThrow(
        'No files found',
      );
    });

    it('separates two injectors that live at the same time, with the same providers', async () => {
      const providers = [provideDuckDBTesting()];
      const parent = TestBed.inject(EnvironmentInjector);
      const one = createEnvironmentInjector(providers, parent);
      const two = createEnvironmentInjector(providers, parent);
      await Promise.all(
        [one, two].map((injector, id) =>
          injector
            .get(DuckDB)
            .query(sql`CREATE TABLE mine AS SELECT ${id}::INT AS id`),
        ),
      );

      const read = (injector: EnvironmentInjector) =>
        injector.get(DuckDB).query(sql`FROM mine`);
      expect(await read(one)).toEqual([{ id: 0 }]);
      one.destroy();
      expect(await read(two)).toEqual([{ id: 1 }]);
      two.destroy();
    });

    it('starts from an empty database again when init failed', async () => {
      let attempts = 0;
      const duckdb = setup({
        init: async ({ connection }) => {
          await connection.query('CREATE TABLE once AS SELECT 1 AS id');
          if (++attempts === 1) throw new Error('No data');
        },
      });
      await expect(duckdb.query(tables)).rejects.toThrow('No data');
      expect(await duckdb.query(tables)).toEqual([{ table_name: 'once' }]);
    });
  });

  describe('when the injector is destroyed', () => {
    it('closes what a test still holds, for the good of the next one', async () => {
      const duckdb = setup();
      const db = await duckdb.database();
      const connection = await db.connect();
      const statement = await connection.prepare('SELECT 1');
      const reader = await connection.send('FROM range(100000)', true);
      TestBed.resetTestingModule();

      const next = setup();
      await next.query(sql`CREATE TABLE kept AS SELECT 1 AS id`);
      await expect(db.connect()).rejects.toThrow('was shut down');
      await expect(connection.query('SELECT 1')).rejects.toThrow(
        'was shut down',
      );
      await expect(statement.query()).rejects.toThrow('was shut down');
      await expect(
        (async () => {
          for await (const batch of reader) void batch;
        })(),
      ).rejects.toThrow('connection was closed');
      await expect(connection.close()).resolves.toBeUndefined();
      await expect(duckdb.query(sql`SELECT 1`)).rejects.toMatchObject({
        code: 'destroyed',
      });
      expect(await next.query(sql`FROM kept`)).toEqual([{ id: 1 }]);
    });

    it('stops a start that is under way', async () => {
      const init = vi.fn();
      const query = setup({ init }).query(sql`SELECT 1`);
      TestBed.resetTestingModule();
      await expect(query).rejects.toMatchObject({ code: 'destroyed' });

      expect(await setup().query(sql`SELECT 1 AS one`)).toEqual([{ one: 1 }]);
      expect(init).not.toHaveBeenCalled();
    });
  });

  describe('helpers and offline extensions', () => {
    it('exports jsdom-safe textBytes() and jsonBytes() helpers', async () => {
      const { textBytes, jsonBytes } = await import('./bytes');
      const text = textBytes('id\n1');
      const json = jsonBytes([{ id: 1 }]);
      expect(text).toBeInstanceOf(ArrayBuffer);
      expect(json).toBeInstanceOf(ArrayBuffer);
      expect(new TextDecoder().decode(text)).toBe('id\n1');
      expect(JSON.parse(new TextDecoder().decode(json))).toEqual([{ id: 1 }]);
    });

    it('accepts full DuckDBOptions literals and loads extensions from a local folder without spawning downloads', async () => {
      const fs = await import('node:fs');
      const os = await import('node:os');
      const path = await import('node:path');
      const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'duckkit-ext-'));
      const emptyHome = fs.mkdtempSync(path.join(os.tmpdir(), 'duckkit-home-'));
      const proc = globalThis.process as unknown as {
        getBuiltinModule: (id: string) => Record<string, unknown>;
      };
      const origGetBuiltinModule = proc.getBuiltinModule.bind(proc);
      const spawnMock = vi.fn(() => {
        throw new Error('unexpected network download');
      });
      let spy: ReturnType<typeof vi.spyOn> | undefined;
      try {
        const probe = setup();
        const [{ version, platform }] = await probe.query<{
          version: string;
          platform: string;
        }>(
          sql`SELECT library_version AS version, platform FROM pragma_version(), pragma_platform()`,
        );
        const cached = path.join(
          os.homedir(),
          '.duckdb/extensions/extensions.duckdb.org',
          version,
          platform,
          'json.duckdb_extension.wasm',
        );
        if (!fs.existsSync(cached)) {
          await probe.query(sql`SELECT json_array(1, 2)::VARCHAR AS j`);
        }
        const targetDir = path.join(tempDir, version, platform);
        fs.mkdirSync(targetDir, { recursive: true });
        fs.copyFileSync(
          cached,
          path.join(targetDir, 'json.duckdb_extension.wasm'),
        );
        spy = vi.spyOn(proc, 'getBuiltinModule').mockImplementation((id) => {
          if (id === 'os') {
            return { ...origGetBuiltinModule('os'), homedir: () => emptyHome };
          }
          if (id === 'child_process') {
            return {
              ...origGetBuiltinModule('child_process'),
              spawnSync: spawnMock,
            };
          }
          return origGetBuiltinModule(id);
        });
        TestBed.resetTestingModule();
        const offline = setup({
          extensions: tempDir,
          bundles: undefined,
          storage: undefined,
        });
        await expect(
          offline.query(sql`SELECT json_array(1, 2)::VARCHAR AS j`),
        ).resolves.toEqual([{ j: '[1,2]' }]);
        expect(spawnMock).not.toHaveBeenCalled();
      } finally {
        spy?.mockRestore();
        fs.rmSync(tempDir, { recursive: true, force: true });
        fs.rmSync(emptyHome, { recursive: true, force: true });
      }
    });
  });
});
