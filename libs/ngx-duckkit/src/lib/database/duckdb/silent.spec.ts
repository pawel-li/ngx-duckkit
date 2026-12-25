import { EnvironmentInjector, createEnvironmentInjector } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { KeptDuckDB, keepDuckDB } from '../../../testing/node-duckdb';
import { fakeBrowser } from '../../../testing/tabs';
import { sql } from '../../core/sql/sql';
import { SIGN_OF_LIFE, SILENCE_LIMIT } from '../instantiate/constants';
import { selfHostedBundles } from '../instantiate/instantiate';
import { DatabaseTabs } from '../tabs/tabs';
import { DuckDB, provideDuckDB } from './duckdb';
import { DuckDBOptions } from './types';

// Each test waits for DuckDB, which takes seconds on a busy machine.
vi.setConfig({ testTimeout: 60_000 });

interface Request {
  readonly messageId: number;
  readonly type: string;
  readonly data: unknown;
}

describe('A worker that says nothing', () => {
  let kept: KeptDuckDB;
  beforeAll(() => {
    kept = keepDuckDB();
  });
  afterAll(() => kept.end());

  /** Stands in for a worker. Once it is dead it takes what it is sent, as a real one does. */
  interface MortalWorker {
    isDead: boolean;
    isTerminated: boolean;
    readonly requests: Request[];
    /** Sends on what it kept while it was `isBusy`. */
    isBusy: boolean;
    goOn(): void;
    dispatchEvent(event: Event): boolean;
  }
  let workers: MortalWorker[];
  let pages: Set<EnvironmentInjector>;
  let visible: DocumentVisibilityState;
  /** Of the listeners that the page got since the test began. */
  let listeners: { type: string; signal: AbortSignal | undefined }[];

  beforeEach(async () => {
    await kept.reset();
    workers = [];
    pages = new Set();
    listeners = [];
    visible = 'visible';
    vi.stubGlobal(
      'Worker',
      class extends kept.Worker implements MortalWorker {
        isDead = false;
        isBusy = false;
        isTerminated = false;
        readonly requests: Request[] = [];
        readonly #waiting: Request[] = [];
        constructor(url: string) {
          super(url);
          workers.push(this);
        }
        override postMessage(request: Request, transfer: ArrayBuffer[]) {
          this.requests.push(request);
          if (this.isDead) return;
          if (this.isBusy) this.#waiting.push(request);
          else super.postMessage(request, transfer);
        }
        goOn() {
          this.isBusy = false;
          for (const request of this.#waiting.splice(0))
            super.postMessage(request, []);
        }
        override terminate() {
          this.isTerminated = true;
          super.terminate();
        }
      },
    );
    vi.spyOn(document, 'visibilityState', 'get').mockImplementation(
      () => visible,
    );
    for (const target of [document, window]) {
      const add = target.addEventListener.bind(target);
      vi.spyOn(target, 'addEventListener').mockImplementation(((
        type: string,
        listener: EventListener,
        options?: AddEventListenerOptions,
      ) => {
        if (/visibilitychange|pageshow/.test(type))
          listeners.push({ type, signal: options?.signal });
        add(type, listener, options);
      }) as typeof target.addEventListener);
    }
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  });

  afterEach(() => {
    for (const page of pages) page.destroy();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  function openPage(options: DuckDBOptions = {}) {
    const page = createEnvironmentInjector(
      [provideDuckDB({ bundles: selfHostedBundles(), ...options })],
      TestBed.inject(EnvironmentInjector),
    );
    pages.add(page);
    return { page, duckdb: page.get(DuckDB) };
  }

  async function start(options?: DuckDBOptions) {
    const { page, duckdb } = openPage(options);
    await duckdb.query(sql`SELECT 0`);
    const [worker] = workers;
    worker.requests.length = 0;
    return { page, duckdb, worker };
  }

  function show(state: DocumentVisibilityState) {
    visible = state;
    document.dispatchEvent(new Event('visibilitychange'));
  }
  const seconds = (count: number) => vi.advanceTimersByTime(count * 1000);
  const sent = ({ requests }: MortalWorker) => requests.map(({ type }) => type);
  /** Lets answers arrive. */
  const settle = () => new Promise((resolve) => setTimeout(resolve, 100));
  const caught = (promise: Promise<unknown>) =>
    promise.then(
      () => expect.unreachable('It did not reject.'),
      (error: unknown) => error,
    );
  const GONE = {
    code: 'worker-failed',
    message:
      '[ngx-duckkit] The DuckDB worker failed: it has not answered for 30 seconds.',
  };

  it('is given up some time after the page is visible again, and the next query starts another', async () => {
    const { duckdb, worker } = await start();
    show('hidden');
    worker.isDead = true;
    expect(sent(worker)).toEqual([]);
    show('visible');
    expect(sent(worker)).toEqual(['PING']);

    const waiting = caught(duckdb.query(sql`SELECT 1`));
    seconds(SILENCE_LIMIT - 1);
    expect(duckdb.status()).toBe('ready');
    seconds(1);
    expect(duckdb.status()).toBe('error');
    expect(await waiting).toMatchObject(GONE);
    expect(worker.isTerminated).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
    await expect(duckdb.query(sql`SELECT 1 AS a`)).resolves.toEqual([{ a: 1 }]);
    expect(workers).toHaveLength(2);
  });

  it('is asked when the page comes from the back/forward cache, and only then', async () => {
    const { duckdb, worker } = await start();
    worker.isDead = true;
    const showPage = (persisted: boolean) =>
      window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted }));
    showPage(false);
    expect(sent(worker)).toEqual([]);
    showPage(true);
    show('visible');
    // Once, though there are two events.
    expect(sent(worker)).toEqual(['PING']);
    seconds(SILENCE_LIMIT);
    expect(duckdb.error()).toMatchObject(GONE);
  });

  it('is asked before a query that is faster than the event', async () => {
    const { duckdb, worker } = await start();
    show('hidden');
    worker.isDead = true;
    visible = 'visible';
    const pending = caught(duckdb.query(sql`SELECT 1 AS a`));
    await vi.waitUntil(() => worker.requests.length > 1);
    document.dispatchEvent(new Event('visibilitychange'));
    expect(sent(worker)).toEqual(['PING', 'RUN_QUERY']);
    seconds(SILENCE_LIMIT);
    expect(await pending).toMatchObject(GONE);
  });

  it('is fine once it answers', async () => {
    const { duckdb, worker } = await start();
    show('hidden');
    worker.isBusy = true;
    show('visible');
    seconds(SILENCE_LIMIT - 1);
    worker.goOn();
    await vi.waitUntil(() => vi.getTimerCount() === 0);
    seconds(SILENCE_LIMIT);
    expect(duckdb.status()).toBe('ready');
    // The page was there all the time, so nobody asks.
    await duckdb.query(sql`SELECT 1`);
    expect(sent(worker)).toEqual(['PING', 'RUN_QUERY']);
  });

  it('may be busy for as long as it takes, also with a query of the app itself', async () => {
    const { duckdb, worker } = await start();
    const connection = await duckdb.connection();
    worker.isBusy = true;
    const own = connection.query('SELECT 1 AS a');
    show('hidden');
    show('visible');
    const next = duckdb.query(sql`SELECT 2 AS a`);
    seconds(3600);
    // A question that waits behind it does not count either.
    const asked = (await duckdb.database()).ping();
    seconds(3600);
    expect(duckdb.status()).toBe('ready');
    worker.goOn();
    await Promise.all([own, asked]);
    await expect(next).resolves.toEqual([{ a: 2 }]);
  });

  it('has only the time counted in which people see the page', async () => {
    const { duckdb, worker } = await start();
    show('hidden');
    worker.isDead = true;
    show('visible');
    seconds(SILENCE_LIMIT - 1);
    show('hidden');
    seconds(3600);
    show('visible');
    expect(duckdb.status()).toBe('ready');
    seconds(1);
    expect(duckdb.status()).toBe('error');
  });

  it('is given up when it hangs on the question whether DuckDB works', async () => {
    const { duckdb, worker } = await start();
    const connection = await duckdb.connection();
    const { query } = connection;
    connection.query = (async (text: string) => {
      worker.isDead = true;
      if (text === SIGN_OF_LIFE) return query.call(connection, text);
      throw new Error('memory access out of bounds');
    }) as typeof query;
    const failed = caught(duckdb.query(sql`SELECT 1 AS a`));
    await vi.waitUntil(() => worker.requests.length > 0);
    seconds(SILENCE_LIMIT);
    expect(await failed).toMatchObject(GONE);
  });

  it('has listeners on the page only while DuckDB runs in it', async () => {
    const { page, duckdb } = openPage();
    expect(listeners).toEqual([]);
    await duckdb.query(sql`SELECT 1`);
    expect(listeners.map(({ type }) => type)).toEqual([
      'visibilitychange',
      'pageshow',
    ]);
    const left = () => listeners.filter(({ signal }) => !signal?.aborted);
    expect(left()).toHaveLength(2);
    workers[0].dispatchEvent(new ErrorEvent('error', { message: 'gone' }));
    expect(left()).toEqual([]);
    await duckdb.query(sql`SELECT 1`);
    expect(left()).toHaveLength(2);
    pages.delete(page);
    page.destroy();
    await settle();
    expect(left()).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('is asked only by the tab that runs it, and may be busy with a query of another', async () => {
    const browser = fakeBrowser();
    const storage = () => ({
      open: async () => undefined,
      tabs: new DatabaseTabs('app.db', browser.openTab()),
    });
    const host = await start({ storage: storage() });
    const guest = openPage({ storage: storage() });
    await guest.duckdb.query(sql`SELECT 0`);
    const { worker } = host;
    worker.requests.length = 0;

    show('hidden');
    show('visible');
    expect(sent(worker)).toEqual(['PING']);
    await vi.waitUntil(() => vi.getTimerCount() === 0);

    worker.isBusy = true;
    const long = guest.duckdb.query(sql`SELECT 1 AS a`);
    await vi.waitUntil(() => worker.requests.length > 1);
    show('hidden');
    show('visible');
    seconds(3600);
    worker.goOn();
    await expect(long).resolves.toEqual([{ a: 1 }]);

    worker.isDead = true;
    show('visible');
    seconds(SILENCE_LIMIT);
    expect(host.duckdb.error()).toMatchObject(GONE);
    await vi.waitUntil(() => guest.duckdb.status() === 'error');
    expect(guest.duckdb.error()).toMatchObject(GONE);
  });
});
