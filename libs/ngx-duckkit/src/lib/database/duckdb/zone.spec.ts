import {
  HttpClient,
  HttpResponse,
  provideHttpClient,
} from '@angular/common/http';
import {
  ApplicationRef,
  EnvironmentInjector,
  ErrorHandler,
  NgZone,
  createEnvironmentInjector,
  inject,
} from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { of } from 'rxjs';
import {
  KeptDuckDB,
  keepDuckDB,
  nodeDuckDB,
  startBlockingDuckDB,
} from '../../../testing/node-duckdb';
import { sql } from '../../core/sql/sql';
import { sqlResource } from '../../resource/sql-resource/sql-resource';
import { fromHttp } from '../from-http/from-http';
import { incremental } from '../incremental/incremental';
import { selfHostedBundles } from '../instantiate/instantiate';
import { DuckDB, provideDuckDB } from './duckdb';
import { DuckDBOptions } from './types';

// Some of the tests start a real DuckDB, which takes seconds on a busy machine.
vi.setConfig({ testTimeout: 30_000 });

/*
 * zone.js is not installed. This NgZone notes where code runs as Zone.js would: through
 * AsyncLocalStorage, what resumes after an `await` is still inside or outside.
 */
const { AsyncLocalStorage } =
  globalThis.process.getBuiltinModule('async_hooks');
const zone = new AsyncLocalStorage<boolean>();
/** An app's code is inside Angular's zone to begin with. */
const inside = () => zone.getStore() ?? true;
const trackingZone = {
  run: <T>(fn: () => T): T => zone.run(true, fn),
  runOutsideAngular: <T>(fn: () => T): T => zone.run(false, fn),
} as NgZone;

const csv = (text: string) => ({
  data: new TextEncoder().encode(text),
  format: 'csv' as const,
});

/** Where each piece of code ran, by what it is. */
let ran: Record<string, boolean[]>;
const note = (what: string) => (ran[what] ??= []).push(inside());

describe('DuckDB and NgZone', () => {
  let blocking: Awaited<ReturnType<typeof startBlockingDuckDB>>;

  beforeAll(async () => {
    blocking = await startBlockingDuckDB();
  });

  beforeEach(() => (ran = {}));
  afterEach(() => vi.unstubAllGlobals());

  function setup(options: DuckDBOptions, providers: unknown[] = []) {
    TestBed.configureTestingModule({ providers: [provideHttpClient()] });
    const injector = createEnvironmentInjector(
      [
        { provide: NgZone, useValue: trackingZone },
        provideDuckDB(options),
        ...(providers as []),
      ],
      TestBed.inject(EnvironmentInjector),
    );
    return { duckdb: injector.get(DuckDB), injector };
  }

  it('calls instantiate and uses the database outside, and gives the results', async () => {
    const { db } = nodeDuckDB(blocking);
    const connect = db.connect.bind(db);
    db.connect = async () => {
      note('connect');
      const connection = await connect();
      for (const method of ['query', 'prepare'] as const) {
        const call = connection[method].bind(connection) as (
          text: string,
        ) => Promise<never>;
        connection[method] = (text: string) => {
          note(method);
          return call(text);
        };
      }
      return connection;
    };
    const { duckdb } = setup({
      instantiate: async () => (note('instantiate'), db),
    });

    await expect(duckdb.query(sql`SELECT ${1} AS a`)).resolves.toEqual([
      { a: 1 },
    ]);
    await expect(duckdb.query(sql`SELECT 2 AS a`)).resolves.toEqual([{ a: 2 }]);
    const file = await duckdb.toFile(sql`SELECT ${3} AS a`, 'a.csv');
    expect(file.size).toBeGreaterThan(0);

    expect(Object.keys(ran).sort()).toEqual([
      'connect',
      'instantiate',
      'prepare',
      'query',
    ]);
    expect(Object.values(ran).flat()).not.toContain(true);
    expect(inside()).toBe(true);
  });

  it('checks rows with a schema in the zone of the caller, as it is code of the app', async () => {
    const { db } = nodeDuckDB(blocking);
    const { duckdb } = setup({ instantiate: async () => db });
    const query = () =>
      duckdb.query(sql`SELECT ${1} AS a`, () => note('schema'));

    await query();
    await trackingZone.runOutsideAngular(query);

    expect(ran['schema']).toEqual([true, false]);
  });

  it('runs init, table loaders, changes and HttpClient inside, with inject()', async () => {
    const { db } = nodeDuckDB(blocking);
    const http = {
      get: () => (
        note('http'),
        of(new HttpResponse({ body: csv('a\n3\n').data.buffer }))
      ),
    };
    const { duckdb } = setup(
      {
        instantiate: async () => db,
        tables: {
          zone_loader: {
            source: async () => {
              inject(DuckDB);
              note('loader');
              return csv('id,version\n1,1\n');
            },
            incremental: incremental({
              changes: () => {
                inject(DuckDB);
                note('changes');
                return async () => (
                  note('changes loader'),
                  csv('id,version\n2,2\n')
                );
              },
              key: 'id',
              version: 'version',
            }),
          },
          zone_http: fromHttp('/api/a.csv'),
        },
        init: async ({ connection }) => {
          inject(DuckDB);
          note('init');
          await connection.query('SELECT 1');
        },
      },
      [{ provide: HttpClient, useValue: http }],
    );

    await duckdb.database();
    await duckdb.refresh('zone_loader');
    await duckdb.refresh('zone_http');

    await expect(
      duckdb.query(
        sql`SELECT count(*)::INTEGER AS rows, (FROM zone_http) AS a FROM zone_loader`,
      ),
    ).resolves.toEqual([{ rows: 2, a: 3 }]);
    expect(ran).toEqual({
      init: [true],
      loader: [true],
      changes: [true],
      'changes loader': [true],
      http: [true, true],
    });
  });

  it('reports what init throws, as without a zone', async () => {
    const { db } = nodeDuckDB(blocking);
    const cause = new Error('no init');
    const { duckdb } = setup({
      instantiate: async () => db,
      init: () => {
        throw cause;
      },
    });

    await expect(duckdb.query(sql`SELECT 1`)).rejects.toMatchObject({
      name: 'DuckDBStartError',
      cause,
    });
    expect(duckdb.status()).toBe('error');
  });

  it('reports a failed refresh of an old table to the ErrorHandler inside', async () => {
    const kept = keepDuckDB();
    vi.stubGlobal('Worker', kept.Worker);
    let fail = false;
    const errors: unknown[] = [];
    const options: DuckDBOptions = {
      bundles: selfHostedBundles(),
      storage: { open: async () => undefined },
      tables: {
        old: {
          source: async () => {
            if (fail) throw new Error('offline');
            return csv('a\n1\n');
          },
          maxAge: 0,
        },
      },
    };
    const handler = {
      provide: ErrorHandler,
      useValue: {
        handleError: (error: unknown) => (note('handler'), errors.push(error)),
      },
    };

    const first = setup(options, [handler]);
    await first.duckdb.query(sql`FROM old`);
    first.injector.destroy();
    TestBed.resetTestingModule();
    fail = true;
    const { duckdb } = setup(options, [handler]);
    await duckdb.query(sql`FROM old`);

    await vi.waitFor(() => expect(errors).toHaveLength(1));
    expect(ran['handler']).toEqual([true]);
    await kept.end();
  });

  describe('with a worker', () => {
    let kept: KeptDuckDB;

    beforeAll(() => {
      kept = keepDuckDB();
    });
    afterAll(() => kept.end());

    it('creates it, listens to it and posts to it outside', async () => {
      class Watched extends kept.Worker {
        constructor(url: string) {
          super(url);
          note('new Worker');
        }
        override addEventListener(
          ...args: Parameters<EventTarget['addEventListener']>
        ): void {
          note('listen');
          super.addEventListener(...args);
        }
        override postMessage(
          ...args: Parameters<InstanceType<KeptDuckDB['Worker']>['postMessage']>
        ): void {
          note('post');
          super.postMessage(...args);
        }
      }
      vi.stubGlobal('Worker', Watched);
      const { duckdb, injector } = setup({ bundles: selfHostedBundles() });

      await expect(duckdb.query(sql`SELECT ${5} AS a`)).resolves.toEqual([
        { a: 5 },
      ]);

      expect(Object.keys(ran).sort()).toEqual(['listen', 'new Worker', 'post']);
      expect(Object.values(ran).flat()).not.toContain(true);
      injector.destroy();
    });

    it('hears outside how far the download is, and asks for its total there', async () => {
      vi.stubGlobal(
        'Worker',
        class extends kept.Worker {
          override postMessage(
            request: { messageId: number; type: string; data: unknown },
            transfer: ArrayBuffer[],
          ): void {
            if (request.type === 'INSTANTIATE') {
              const data = {
                requestId: request.messageId,
                type: 'INSTANTIATE_PROGRESS',
                data: { bytesLoaded: 1, bytesTotal: 2 },
              };
              // In here, as the listeners are added in the same zone.
              this.dispatchEvent(new MessageEvent('message', { data }));
            }
            super.postMessage(request, transfer);
          }
        },
      );
      vi.stubGlobal('fetch', async () => (note('fetch'), new Response()));
      const { duckdb, injector } = setup({ bundles: selfHostedBundles() });
      expect(duckdb.download()).toBeUndefined();

      await duckdb.query(sql`SELECT 1`);

      expect(ran).toEqual({ fetch: [false] });
      injector.destroy();
    });
  });

  it('works in a zoneless app, with the NgZone of Angular', async () => {
    const { db } = nodeDuckDB(blocking);
    TestBed.configureTestingModule({
      providers: [provideDuckDB({ instantiate: async () => db })],
    });
    const rows = TestBed.runInInjectionContext(() =>
      sqlResource<{ a: number }>(({ sql }) => sql`SELECT ${7} AS a`),
    );

    await TestBed.inject(ApplicationRef).whenStable();

    expect(rows.value()).toEqual([{ a: 7 }]);
  });
});
