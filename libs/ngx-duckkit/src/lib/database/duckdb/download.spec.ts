import {
  EnvironmentInjector,
  computed,
  createEnvironmentInjector,
} from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { KeptDuckDB, keepDuckDB } from '../../../testing/node-duckdb';
import { fakeBrowser } from '../../../testing/tabs';
import { sql } from '../../core/sql/sql';
import {
  instantiateDuckDB,
  selfHostedBundles,
} from '../instantiate/instantiate';
import { DatabaseTabs } from '../tabs/tabs';
import { DuckDB, provideDuckDB } from './duckdb';
import { DuckDBOptions } from './types';

// Some of the tests start a real DuckDB, which takes seconds on a busy machine.
vi.setConfig({ testTimeout: 30_000 });

describe('DuckDB.download()', () => {
  let kept: KeptDuckDB;
  /** Every worker that was started, in order. Each waits for its `.wasm` file. */
  let workers: DownloadingWorker[];

  interface DownloadingWorker extends EventTarget {
    /** Says how much of the file has arrived. Of how much, only with `total`. */
    progress(loaded: number, total?: number): void;
    /** Has the whole file, so that DuckDB starts. */
    arrive(): void;
    readonly ended: boolean;
  }

  beforeAll(() => {
    kept = keepDuckDB();
  });

  afterAll(() => kept.end());

  beforeEach(async () => {
    await kept.reset();
    workers = [];
    vi.stubGlobal(
      'Worker',
      class extends kept.Worker implements DownloadingWorker {
        ended = false;
        arrive!: () => void;
        progress!: (loaded: number, total?: number) => void;

        override postMessage(
          request: { messageId: number; type: string; data: unknown },
          transfer: ArrayBuffer[],
        ): void {
          const send = () => super.postMessage(request, transfer);
          if (request.type !== 'INSTANTIATE') return send();
          this.arrive = send;
          this.progress = (bytesLoaded: number, bytesTotal = 0) => {
            const now = new Date();
            const data = {
              requestId: request.messageId,
              type: 'INSTANTIATE_PROGRESS',
              data: { startedAt: now, updatedAt: now, bytesLoaded, bytesTotal },
            };
            this.dispatchEvent(new MessageEvent('message', { data }));
          };
          workers.push(this);
        }

        override terminate(): void {
          this.ended = true;
          super.terminate();
        }
      },
    );
    // DuckDB-WASM logs what a worker reports.
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  function setup(options: DuckDBOptions = {}) {
    const injector = createEnvironmentInjector(
      [provideDuckDB({ bundles: selfHostedBundles(), ...options })],
      TestBed.inject(EnvironmentInjector),
    );
    return { injector, duckdb: injector.get(DuckDB) };
  }

  /** The worker of the start with this number, once it waits for its file. */
  const worker = (start = 1) =>
    vi.waitFor(() => {
      expect(workers).toHaveLength(start);
      return workers[start - 1];
    });

  it('is there from the first report until the file has arrived', async () => {
    const seen: unknown[] = [];
    const { duckdb } = setup({
      init: () => void seen.push(duckdb.status(), duckdb.download()),
    });
    // As a template reads it.
    const megabytes = computed(() => {
      const download = duckdb.download();
      return download && `${download.loaded / 1e6} MB`;
    });
    expect(megabytes()).toBeUndefined();

    const query = duckdb.query(sql`SELECT 1 AS a`);
    const { progress, arrive } = await worker();
    expect(duckdb.status()).toBe('loading');
    expect(megabytes()).toBeUndefined();

    progress(12_000_000);
    expect(duckdb.download()).toStrictEqual({
      loaded: 12_000_000,
      total: undefined,
    });
    expect(megabytes()).toBe('12 MB');
    progress(24_000_000);
    expect(megabytes()).toBe('24 MB');

    arrive();
    await expect(query).resolves.toEqual([{ a: 1 }]);
    // Over before the tables load and `init` runs.
    expect(seen).toEqual(['loading', undefined]);
    expect(megabytes()).toBeUndefined();
    expect(duckdb.status()).toBe('ready');
  });

  it('has the total of a file that the server does not compress, once somebody reads it', async () => {
    const headers = { 'content-length': '36000000' };
    const response = new Response(null, { headers });
    Object.defineProperty(response, 'type', { value: 'basic' });
    const fetch = vi.fn(async () => response);
    vi.stubGlobal('fetch', fetch);
    const { duckdb } = setup();
    void duckdb.database();
    const { progress, arrive } = await worker();

    progress(1000, 36_000_000);
    progress(2000, 36_000_000);
    // Most apps do not show it, so they do not pay for the request.
    expect(fetch).not.toHaveBeenCalled();

    expect(duckdb.download()).toEqual({ loaded: 2000, total: undefined });
    progress(3000, 36_000_000);
    await vi.waitFor(() => {
      progress(4000, 36_000_000);
      expect(duckdb.download()).toEqual({ loaded: 4000, total: 36_000_000 });
    });
    expect(fetch).toHaveBeenCalledOnce();

    arrive();
    await duckdb.database();
    expect(duckdb.download()).toBeUndefined();
  });

  it('ends when the start fails, and begins anew with the next one', async () => {
    const { duckdb } = setup();
    const failed = expect(duckdb.query(sql`SELECT 1`)).rejects.toMatchObject({
      code: 'start-failed',
    });
    const first = await worker();
    first.progress(30_000_000);
    first.dispatchEvent(new Event('error'));
    await failed;
    expect(duckdb.status()).toBe('error');
    expect(duckdb.download()).toBeUndefined();

    const query = duckdb.query(sql`SELECT 1 AS a`);
    const second = await worker(2);
    expect(duckdb.download()).toBeUndefined();
    second.progress(1000);
    // The browser may still deliver what the first one had sent.
    first.progress(31_000_000);
    expect(duckdb.download()?.loaded).toBe(1000);

    second.arrive();
    await expect(query).resolves.toEqual([{ a: 1 }]);
    expect(duckdb.download()).toBeUndefined();
  });

  it('ends with the download also when the injector is destroyed before', async () => {
    const { duckdb, injector } = setup();
    const failed = expect(duckdb.query(sql`SELECT 1`)).rejects.toMatchObject({
      code: 'destroyed',
    });
    const downloading = await worker();
    downloading.progress(1000);

    injector.destroy();
    await failed;
    downloading.progress(2000);
    downloading.arrive();

    await vi.waitFor(() => expect(downloading.ended).toBe(true));
    expect(duckdb.download()).toBeUndefined();
  });

  it('says nothing when the app starts DuckDB itself', async () => {
    const { duckdb } = setup({
      instantiate: () => instantiateDuckDB({ bundles: selfHostedBundles() }),
    });
    const query = duckdb.query(sql`SELECT 1 AS a`);
    const { progress, arrive } = await worker();
    progress(12_000_000);
    expect(duckdb.status()).toBe('loading');
    expect(duckdb.download()).toBeUndefined();
    arrive();
    await expect(query).resolves.toEqual([{ a: 1 }]);
  });

  it('is there in the tab that runs DuckDB, and not in those that share it', async () => {
    const browser = fakeBrowser();
    const openTab = () =>
      setup({
        storage: {
          open: async () => undefined,
          tabs: new DatabaseTabs('app.db', browser.openTab()),
        },
      });
    const host = openTab();
    const first = host.duckdb.query(sql`SELECT 1 AS a`);
    const { progress, arrive } = await worker();
    const guest = openTab();
    const second = guest.duckdb.query(sql`SELECT 2 AS a`);

    progress(12_000_000);
    expect(host.duckdb.download()?.loaded).toBe(12_000_000);
    expect(guest.duckdb.status()).toBe('loading');
    expect(guest.duckdb.download()).toBeUndefined();

    arrive();
    await expect(first).resolves.toEqual([{ a: 1 }]);
    await expect(second).resolves.toEqual([{ a: 2 }]);
    expect(workers).toHaveLength(1);
    guest.injector.destroy();
    host.injector.destroy();
  });
});
