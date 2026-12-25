import { FakeTab, fakeBrowser } from '../../../testing/tabs';
import { isTabClosed } from '../../core/errors/errors';
import { DuckDBStartError, workerFailed } from '../errors/errors';
import { HELLO_INTERVAL } from './constants';
import { DatabaseTab, DatabaseTabs } from './tabs';
import { TabBrowser, WorkerRequest, WorkerResponse } from './types';

/** Lets every message that is on its way arrive, with what it sets off. */
async function settle() {
  for (let i = 0; i < 30; i++)
    await new Promise((resolve) => setImmediate(resolve));
}

/** DuckDB's worker, as far as the protocol goes. A test may hold its answers back. */
class FakeWorker extends EventTarget {
  readonly requests: WorkerRequest[] = [];
  isBusy = false;
  isTerminated = false;
  #connections = 100;

  postMessage(request: WorkerRequest): void {
    this.requests.push(request);
    if (!this.isBusy) setImmediate(() => this.answer(request));
  }

  answer({ messageId, type, data }: WorkerRequest): void {
    if (type === 'CONNECT')
      this.send(messageId, 'CONNECTION_INFO', ++this.#connections);
    else if (type === 'FAIL')
      this.send(messageId, 'ERROR', { name: 'Error', message: 'no table' });
    else this.send(messageId, type === 'RUN_QUERY' ? 'RESULT' : 'OK', data);
  }

  send(requestId: number, type: string, data?: unknown): void {
    if (this.isTerminated) return;
    const response: WorkerResponse = { requestId, type, data };
    this.dispatchEvent(new MessageEvent('message', { data: response }));
  }

  terminate(): void {
    this.isTerminated = true;
  }

  /** What it was asked, but for `RUN_QUERY`. */
  get asked(): unknown[] {
    return this.requests
      .filter(({ type }) => type !== 'RUN_QUERY')
      .map(({ type, data }) => (data === undefined ? type : [type, data]));
  }
}

/** Asks as DuckDB-WASM does: with numbers from 0 up, on the worker that it is given. */
function client(worker: EventTarget & { postMessage(it: unknown): void }) {
  let requests = 0;
  const waiting = new Map<number, (response: WorkerResponse) => void>();
  const unknown: WorkerResponse[] = [];
  worker.addEventListener('message', (event) => {
    const response = (event as MessageEvent<WorkerResponse>).data;
    const answer = waiting.get(response.requestId);
    waiting.delete(response.requestId);
    if (answer) answer(response);
    else unknown.push(response);
  });
  return {
    /** Answers that it had not asked for, of which DuckDB-WASM warns on the console. */
    unknown,
    ask: (type: string, data?: unknown) =>
      new Promise<WorkerResponse>((resolve) => {
        const messageId = requests++;
        waiting.set(messageId, resolve);
        worker.postMessage({ messageId, type, data });
      }),
  };
}

const OK = expect.objectContaining({ type: 'OK' });
const CLOSED = {
  name: 'DuckkitError',
  code: 'tab-closed',
  message:
    '[ngx-duckkit] The tab that ran the database "app.db" closed before it answered. A write may be done, or not.',
};

describe('DatabaseTabs', () => {
  let browser: ReturnType<typeof fakeBrowser>;

  beforeEach(() => {
    browser = fakeBrowser();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  });
  afterEach(() => vi.useRealTimers());

  /** Lets time pass in small steps, so that answers come in between. */
  async function wait(milliseconds: number) {
    for (let passed = 0; passed < milliseconds; passed += HELLO_INTERVAL / 2) {
      vi.advanceTimersByTime(HELLO_INTERVAL / 2);
      await settle();
    }
  }

  function open(file = 'app.db', version = '1.0') {
    const fake = browser.openTab();
    const tabs = new DatabaseTabs(file, fake);
    return { fake, tabs, join: () => tabs.join(version) };
  }

  /** Starts DuckDB in a tab that became the host, or uses the one of the host. */
  function use(tab: DatabaseTab) {
    if (tab.worker) return { tab, ...client(tab.worker), worker: undefined };
    const worker = new FakeWorker();
    tab.attach(worker as unknown as Worker);
    const own = client(worker);
    tab.open();
    return { tab, ...own, worker };
  }

  async function start(file?: string, version?: string) {
    const opened = open(file, version);
    return { ...opened, ...use(await opened.join()) };
  }

  /** A tab that runs DuckDB, whose worker the test sees. */
  async function startHost() {
    const { worker, ...host } = await start();
    if (!worker) throw new Error('It is not the host.');
    return { ...host, worker };
  }

  /** How a promise that may be waiting stands. */
  async function stateOf(promise: Promise<unknown>): Promise<unknown> {
    let state: unknown = 'waiting';
    const settled = (result: unknown) => (state = result);
    promise.then(settled, settled);
    await settle();
    return state;
  }

  describe('the first tab', () => {
    it('is the host, and waits for nobody', async () => {
      const tab = await open().join();
      expect(tab.worker).toBeUndefined();
      expect(tab.left.aborted).toBe(false);
      await settle();
      expect(vi.getTimerCount()).toBe(0);
    });

    it('is so also when several open at once', async () => {
      const tabs = Array.from({ length: 5 }, () => open());
      const joining = tabs.map(({ join }) => join());
      const first = await Promise.race(joining);
      expect(first.worker).toBeUndefined();
      await settle();
      use(first);
      const joined = await Promise.all(joining);
      expect(joined.filter(({ worker }) => !worker)).toEqual([first]);
    });

    it('has its own database when it opens another file', async () => {
      await startHost();
      const other = await open('other.db').join();
      expect(other.worker).toBeUndefined();
    });
  });

  describe('the next tab', () => {
    it('waits until the host has the database open, however long that takes', async () => {
      const host = await open().join();
      const joining = open().join();
      await wait(120_000);
      expect(await stateOf(joining)).toBe('waiting');

      use(host);
      const guest = await joining;
      expect(guest.worker).toBeDefined();
      expect(guest.left.aborted).toBe(false);
    });

    it('gets its answers from the worker of the host', async () => {
      const { worker } = await startHost();
      const guest = await start();
      const { data, ...answer } = await guest.ask('RUN_QUERY', [
        7,
        new Uint8Array([1, 2, 3]),
      ]);
      expect(answer).toEqual({ requestId: 0, type: 'RESULT' });
      const [connection, bytes] = data as [number, Uint8Array];
      expect([connection, ...bytes]).toEqual([7, 1, 2, 3]);
      await expect(guest.ask('FAIL')).resolves.toEqual({
        requestId: 1,
        type: 'ERROR',
        data: { name: 'Error', message: 'no table' },
      });
      expect(worker.requests).toHaveLength(2);
    });

    it('gets only its own, though all tabs count from 0', async () => {
      const host = await startHost();
      const guests = [await start(), await start(), await start()];
      host.worker.isBusy = true;
      const asked = [host, ...guests].flatMap(({ ask }, tab) =>
        [1, 2, 3].map(async (query) => {
          const { data } = await ask('RUN_QUERY', `${tab}.${query}`);
          return [data, `${tab}.${query}`];
        }),
      );
      await settle();
      // In another order than they were asked.
      for (const request of [...host.worker.requests].reverse())
        host.worker.answer(request);
      for (const [data, expected] of await Promise.all(asked))
        expect(data).toBe(expected);
      for (const { unknown } of [host, ...guests]) expect(unknown).toEqual([]);
    });

    it('leaves what the worker says unasked to the host', async () => {
      const host = await startHost();
      const guest = await start();
      host.worker.send(0, 'LOG', 'started');
      await settle();
      expect(host.unknown).toHaveLength(1);
      expect(guest.unknown).toEqual([]);
    });

    it('cannot open or reset the database for all', async () => {
      const { worker } = await startHost();
      const guest = await start();
      for (const type of ['INSTANTIATE', 'OPEN', 'RESET'])
        await expect(guest.ask(type)).resolves.toMatchObject({
          type: 'ERROR',
          data: { message: expect.stringContaining('Tabs share this') },
        });
      expect(worker.requests).toEqual([]);
    });

    it('does not wait for an answer to what cannot be sent', async () => {
      await startHost();
      const { tab } = await start();
      await wait(HELLO_INTERVAL);
      const request = { messageId: 0, type: 'X', data: () => undefined };
      expect(() => tab.worker?.postMessage(request)).toThrow('clone');
      expect(vi.getTimerCount()).toBe(0);
    });

    it('does not get in with another version, until the other tabs are gone', async () => {
      const { tab } = await startHost();
      const newer = open('app.db', '2.0');
      await expect(newer.join()).rejects.toMatchObject({
        name: 'DuckDBStartError',
        code: 'storage-in-use',
        message:
          '[ngx-duckkit] The database "app.db" is open in another tab, with another version of this app. Reload or close that tab and try again.',
      });
      expect(browser.locksOf(newer.fake)).toEqual([]);

      tab.leave();
      await expect(newer.join()).resolves.toMatchObject({ worker: undefined });
    });

    it('can be in the same page', async () => {
      const page = browser.openTab();
      const first = await new DatabaseTabs('app.db', page).join('1.0');
      use(first);
      const second = await new DatabaseTabs('app.db', page).join('1.0');
      await expect(use(second).ask('PING')).resolves.toEqual(OK);
    });
  });

  describe('a guest that goes', () => {
    const files = (name: string) => [
      ['REGISTER_FILE_BUFFER', [`${name}.csv`, new Uint8Array([1])]],
      ['REGISTER_FILE_URL', [`${name}.parquet`, 'https://a.b/c', 4, false]],
    ];

    it.each<[string, (it: { fake: FakeTab; tab: DatabaseTab }) => void]>([
      ['closes', ({ tab }) => tab.leave()],
      ['crashes', ({ fake }) => fake.crash()],
      ['ends its worker', ({ tab }) => tab.worker?.terminate()],
    ])('leaves nothing behind in the worker when it %s', async (_, end) => {
      const { worker } = await startHost();
      const guest = await start();
      const other = await start();
      const { data: kept } = await other.ask('CONNECT');
      await other.ask('REGISTER_FILE_BUFFER', ['other.csv', '']);
      const { data: open } = await guest.ask('CONNECT');
      const { data: closed } = await guest.ask('CONNECT');
      await guest.ask('DISCONNECT', closed);
      for (const [type, data] of files('mine'))
        await guest.ask(type as string, data);
      await guest.ask('DROP_FILE', 'mine.csv');
      worker.requests.length = 0;

      end(guest);
      await settle();
      expect(worker.asked).toEqual([
        ['DISCONNECT', open],
        ['DROP_FILE', 'mine.parquet'],
      ]);
      await expect(other.ask('RUN_QUERY', kept)).resolves.toMatchObject({
        type: 'RESULT',
      });
    });

    it('has the connection closed that it had just asked for', async () => {
      const { worker } = await startHost();
      const guest = await start();
      worker.isBusy = true;
      void guest.ask('CONNECT');
      await settle();
      guest.fake.crash();
      await settle();
      expect(worker.asked).toEqual(['CONNECT']);
      worker.isBusy = false;
      worker.answer(worker.requests[0]);
      await settle();
      expect(worker.asked).toEqual(['CONNECT', ['DISCONNECT', 101]]);
    });

    it('drops only its own files when it drops all', async () => {
      const { worker } = await startHost();
      const guest = await start();
      const other = await start();
      await expect(guest.ask('DROP_FILES')).resolves.toEqual({
        requestId: 0,
        type: 'OK',
        data: null,
      });
      await other.ask('REGISTER_FILE_BUFFER', ['other.csv', '']);
      for (const [type, data] of files('mine'))
        await guest.ask(type as string, data);
      await guest.ask('DROP_FILES', ['mine.csv']);
      await guest.ask('DROP_FILES');
      await guest.ask('DROP_FILES', []);
      expect(
        worker.requests.filter(({ type }) => type === 'DROP_FILES'),
      ).toMatchObject([{ data: ['mine.csv'] }, { data: ['mine.parquet'] }]);
    });

    it('cannot close a connection twice, which would free the memory of another', async () => {
      const { worker } = await startHost();
      const guest = await start();
      const { data: connection } = await guest.ask('CONNECT');
      await expect(guest.ask('DISCONNECT', connection)).resolves.toEqual(OK);
      await expect(guest.ask('DISCONNECT', connection)).resolves.toEqual(OK);
      expect(worker.asked).toEqual(['CONNECT', ['DISCONNECT', connection]]);
    });
  });

  describe('when the host goes', () => {
    it.each<[string, (it: { fake: FakeTab; tab: DatabaseTab }) => void]>([
      ['closes', ({ tab }) => tab.leave()],
      ['crashes', ({ fake }) => fake.crash()],
    ])(
      'and %s, answers what its guests wait for, and one of them is next',
      async (_, end) => {
        const host = await startHost();
        const guests = [await start(), await start(), await start()];
        host.worker.isBusy = true;
        const running = guests[0].ask('RUN_QUERY', 'SELECT 1');
        await settle();

        end(host);
        const failed = {
          type: 'ERROR',
          data: { name: 'DuckkitError', message: CLOSED.message },
        };
        await expect(running).resolves.toMatchObject(failed);
        // One after the other gets the lock of the host.
        await settle();
        for (const { tab, ask } of guests) {
          expect(tab.left.reason).toMatchObject(CLOSED);
          await expect(ask('PING')).resolves.toMatchObject(failed);
        }

        // Each starts again when it needs DuckDB.
        const next = await Promise.race(guests.map(({ join }) => join()));
        expect(next.worker).toBeUndefined();
        const { ask } = await (use(next), start());
        await expect(ask('PING')).resolves.toEqual(OK);
        // Nobody waits for an answer any more, so nobody asks for the host.
        await wait(HELLO_INTERVAL);
        expect(vi.getTimerCount()).toBe(0);
      },
    );

    it('has a tab that waited all along take over, and the others follow it', async () => {
      const host = await open().join();
      const second = open().join();
      await settle();
      const third = open().join();
      await settle();

      host.leave();
      const next = await second;
      expect(next.worker).toBeUndefined();
      expect(await stateOf(third)).toBe('waiting');
      use(next);
      expect((await third).worker).toBeDefined();
    });

    it('frees the file before the next one opens it', async () => {
      const host = await startHost();
      const next = open().join();
      await settle();
      const guest = await next;
      expect(guest.worker).toBeDefined();

      host.tab.left.addEventListener('abort', () =>
        expect(host.worker.isTerminated).toBe(true),
      );
      const locks = browser.locksOf(host.fake);
      expect(locks).toContain('ngx-duckkit:app.db');
      host.tab.leave();
      expect(host.worker.isTerminated).toBe(true);
      await settle();
      expect(browser.locksOf(host.fake)).toEqual([]);
    });

    it('does so also when DuckDB-WASM ends the worker', async () => {
      const { fake, tab, worker } = await startHost();
      worker.terminate();
      expect(worker.isTerminated).toBe(true);
      expect(tab.left.reason).toMatchObject(CLOSED);
      await settle();
      expect(browser.locksOf(fake)).toEqual([]);
    });

    it('tells the guests why when its worker has failed', async () => {
      const host = await startHost();
      const guest = await start();
      host.worker.isBusy = true;
      const running = guest.ask('RUN_QUERY');
      await settle();
      host.tab.leave(workerFailed('out of memory'));
      expect(host.worker.isTerminated).toBe(true);
      await expect(running).resolves.toMatchObject({ type: 'ERROR' });
      expect(guest.tab.left.reason).toMatchObject({
        code: 'worker-failed',
        message: '[ngx-duckkit] The DuckDB worker failed: out of memory',
      });
      expect(isTabClosed(guest.tab.left.reason)).toBe(false);
    });

    it('has the next one try when the worker did not start', async () => {
      const host = await open().join();
      const worker = new FakeWorker();
      host.attach(worker as unknown as Worker);
      const joining = open().join();
      await settle();
      host.leave(workerFailed('its script did not load'));
      await expect(joining).resolves.toMatchObject({ worker: undefined });
    });

    it('does not let a guest of the old host take the next one for it', async () => {
      const host = await startHost();
      const guest = await start();
      // The next host was in line before this guest.
      const { from } = { from: 'someone-else' };
      browser
        .openTab()
        .channel('ngx-duckkit:app.db')
        .postMessage({ type: 'host', from });
      await settle();
      expect(guest.tab.left.reason).toMatchObject(CLOSED);
      expect(host.tab.left.aborted).toBe(false);
    });

    it('propagates worker-failed even when host lock release races ahead of the broadcast', async () => {
      const host = await startHost();
      const guest = await start();
      host.tab.leave(workerFailed('boom'));
      await settle();
      expect(guest.tab.left.reason).toMatchObject({
        code: 'worker-failed',
        message: '[ngx-duckkit] The DuckDB worker failed: boom',
      });
      expect(browser.locksOf(host.fake)).toEqual([]);
      expect(browser.locksOf(guest.fake)).toEqual([]);
    });

    it('resets silence count on host handover so a joining tab gets full timeout ticks', async () => {
      const host = await open().join();
      const second = open().join();
      await settle();
      const third = open().join();
      await settle();

      // Host leaves, second becomes host and announces 'host' to third (without opening yet).
      host.leave();
      const next = await second;
      expect(next.worker).toBeUndefined();
      // Even after 2 timer ticks (less than MAX_SILENCE = 3), third must still be waiting.
      await wait(2 * HELLO_INTERVAL);
      expect(await stateOf(third)).toBe('waiting');
      use(next);
      expect((await third).worker).toBeDefined();
    });
  });

  describe('a host that does not answer', () => {
    it('is in the way of a tab that starts', async () => {
      const { fake } = await startHost();
      fake.asleep = true;
      const { join, fake: next } = open();
      const joining = join();
      await wait(2 * HELLO_INTERVAL);
      expect(await stateOf(joining)).toBe('waiting');
      await wait(2 * HELLO_INTERVAL);
      expect(await stateOf(joining)).toMatchObject({
        name: 'DuckDBStartError',
        code: 'storage-in-use',
        message:
          '[ngx-duckkit] The database "app.db" is open in another tab, which does not answer. Close it there and try again.',
      });
      expect(browser.locksOf(next)).toEqual([]);

      fake.asleep = false;
      await expect(join()).resolves.toMatchObject({
        worker: expect.anything(),
      });
    });

    it('is given up by a guest that waits for an answer', async () => {
      const { fake } = await startHost();
      const guest = await start();
      const idle = await start();
      fake.asleep = true;
      const running = guest.ask('RUN_QUERY');
      await wait(2 * HELLO_INTERVAL);
      expect(await stateOf(running)).toBe('waiting');
      await wait(3 * HELLO_INTERVAL);
      expect(await stateOf(running)).toMatchObject({ type: 'ERROR' });
      expect(guest.tab.left.reason).toMatchObject(CLOSED);
      // Nor does one that waits for nothing ask.
      expect(idle.tab.left.aborted).toBe(false);
    });

    it('is not one whose worker takes long', async () => {
      const { worker } = await startHost();
      const guest = await start();
      worker.isBusy = true;
      const running = guest.ask('RUN_QUERY', 'slow');
      await wait(20 * HELLO_INTERVAL);
      expect(await stateOf(running)).toBe('waiting');
      worker.answer(worker.requests[0]);
      await expect(running).resolves.toMatchObject({ data: 'slow' });
      await wait(2 * HELLO_INTERVAL);
      expect(vi.getTimerCount()).toBe(0);
    });
  });

  describe('a page in the back/forward cache', () => {
    it('keeps nothing from the others, and takes part again when it is back', async () => {
      const host = await startHost();
      const guest = await start();
      host.fake.page.dispatchEvent(new Event('pagehide'));
      expect(host.worker.isTerminated).toBe(true);
      expect(host.tab.left.reason).toMatchObject(CLOSED);
      await settle();
      expect(browser.locksOf(host.fake)).toEqual([]);
      expect(guest.tab.left.reason).toMatchObject(CLOSED);

      const joining = host.join();
      expect(await stateOf(joining)).toBe('waiting');
      const next = await guest.join();
      expect(next.worker).toBeUndefined();
      use(next);
      expect(await stateOf(joining)).toBe('waiting');
      host.fake.page.dispatchEvent(new Event('pageshow'));
      expect((await joining).worker).toBeDefined();
    });

    it('goes on from there when it was just starting', async () => {
      await open().join();
      const { fake, join } = open();
      const joining = join();
      await settle();
      fake.page.dispatchEvent(new Event('pagehide'));
      expect(await stateOf(joining)).toMatchObject(CLOSED);
      expect(browser.locksOf(fake)).toEqual([]);
    });
  });

  describe('alone()', () => {
    it('runs one task of a name at a time, in all tabs', async () => {
      const [a, b] = [open().tabs, open().tabs];
      const log: string[] = [];
      const task = (name: string) => async () => {
        log.push(`${name} starts`);
        await settle();
        log.push(`${name} ends`);
        return name;
      };
      await expect(
        Promise.all([
          a.alone('start', task('a'), []),
          b.alone('start', task('b'), []),
        ]),
      ).resolves.toEqual(['a', 'b']);
      expect(log).toEqual(['a starts', 'a ends', 'b starts', 'b ends']);
    });

    it('does not have tasks of other names or databases wait', async () => {
      const never = () => new Promise<never>(() => undefined);
      void open().tabs.alone('start', never, []);
      const run = async () => 'ran';
      await expect(open().tabs.alone('refresh', run, [])).resolves.toBe('ran');
      const other = open('other.db').tabs;
      await expect(other.alone('start', run, [])).resolves.toBe('ran');
    });

    it('goes on after a task that fails, and one whose tab crashes', async () => {
      const [failing, crashing, next] = [open(), open(), open()];
      const failed = failing.tabs.alone(
        'start',
        () => Promise.reject(new Error('no')),
        [],
      );
      await expect(failed).rejects.toThrow('no');
      void crashing.tabs.alone('start', () => new Promise(() => undefined), []);
      await settle();
      const task = vi.fn(async () => 'ran');
      const running = next.tabs.alone('start', task, []);
      await settle();
      expect(task).not.toHaveBeenCalled();
      crashing.fake.crash();
      await expect(running).resolves.toBe('ran');
    });

    it('does not keep the others waiting for a task that is given up', async () => {
      const [a, b] = [open().tabs, open().tabs];
      const stop = new AbortController();
      // It never ends, as when its worker is gone.
      const hanging = a.alone('start', () => new Promise(() => undefined), [
        stop.signal,
      ]);
      const task = vi.fn(async () => 'ran');
      const abandoned = new AbortController();
      const waiting = b.alone('start', task, [abandoned.signal]);
      const next = b.alone('start', async () => 'next', []);
      await settle();
      abandoned.abort(new Error('nobody waits'));
      await expect(waiting).rejects.toThrow('nobody waits');
      stop.abort(new Error('stopped'));
      await expect(hanging).rejects.toThrow('stopped');
      await expect(next).resolves.toBe('next');
      expect(task).not.toHaveBeenCalled();
    });
  });

  it.each(['locks', 'BroadcastChannel'])(
    'says so when the browser has no %s',
    async (missing) => {
      vi.stubGlobal('navigator', missing === 'locks' ? {} : { locks: {} });
      if (missing !== 'locks') vi.stubGlobal('BroadcastChannel', undefined);
      try {
        await expect(new DatabaseTabs('app.db').join('1.0')).rejects.toThrow(
          DuckDBStartError,
        );
        await expect(
          new DatabaseTabs('app.db').join('1.0'),
        ).rejects.toMatchObject({ code: 'storage-unsupported' });
      } finally {
        vi.unstubAllGlobals();
      }
    },
  );

  it('uses the Web Locks and channels of the browser by itself', async () => {
    const { locks } = browser.openTab();
    vi.stubGlobal('navigator', { locks });
    try {
      const tab = await new DatabaseTabs('app.db').join('1.0');
      expect(tab.worker).toBeUndefined();
      window.dispatchEvent(new Event('pagehide'));
      expect(tab.left.aborted).toBe(true);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  describe('says that the browser gives no storage', () => {
    const refused = () => new DOMException('insecure', 'SecurityError');
    const locks = (request: () => unknown) => ({ request });

    it.each<[string, object, unknown]>([
      ['without Web Locks, as without HTTPS', {}, undefined],
      [
        'when it refuses the locks, as in a sandboxed frame',
        { locks: locks(() => Promise.reject(refused())) },
        BroadcastChannel,
      ],
      [
        'when it refuses the channels too, as when all site data is blocked',
        { locks: locks(() => Promise.reject(refused())) },
        class {
          constructor() {
            throw refused();
          }
        },
      ],
      [
        'without BroadcastChannel',
        { locks: locks(() => new Promise(() => undefined)) },
        undefined,
      ],
    ])('%s', async (_, navigator, channel) => {
      vi.stubGlobal('navigator', navigator);
      vi.stubGlobal('BroadcastChannel', channel);
      try {
        const joining = new DatabaseTabs('app.db').join('1.0');
        await expect(joining).rejects.toBeInstanceOf(DuckDBStartError);
        await expect(joining).rejects.toMatchObject({
          code: 'storage-unsupported',
          message: expect.stringMatching(/HTTPS or localhost.*site data/),
        });
      } finally {
        vi.unstubAllGlobals();
      }
    });

    it('but passes any other failure on', async () => {
      const cause = new DOMException('gone', 'InvalidStateError');
      const fake = browser.openTab();
      const tabs = new DatabaseTabs('app.db', {
        ...fake,
        locks: locks(() => Promise.reject(cause)) as never,
      });
      await expect(tabs.join('1.0')).rejects.toBe(cause);
    });
  });

  describe('changes()', () => {
    const listenTo = ({
      tabs,
      fake,
    }: {
      tabs: DatabaseTabs;
      fake: FakeTab;
    }) => {
      const heard: unknown[] = [];
      const changes = tabs.changes((tables) => heard.push(tables ?? 'any'));
      return { heard, changes, fake };
    };

    it('tells the other tabs of a write that changed tables, and only them', async () => {
      const [a, b, c] = [open(), open(), open()].map(listenTo);
      const tell = a.changes.begin(['orders', 'totals']);
      await settle();
      expect(b.heard).toEqual([]);
      tell(true);
      await settle();
      expect(a.heard).toEqual([]);
      expect(b.heard).toEqual([['orders', 'totals']]);
      expect(c.heard).toEqual(b.heard);
    });

    it('does not tell of one that changed nothing', async () => {
      const [a, b] = [open(), open()].map(listenTo);
      a.changes.begin(['orders'])(false);
      await settle();
      a.changes.close();
      await settle();
      expect(b.heard).toEqual([]);
    });

    it('waits for the tab that writes only until that says how it went', async () => {
      const [a, b] = [open(), open()].map(listenTo);
      const tell = a.changes.begin(['orders']);
      await settle();
      expect(browser.waitsOf(b.fake)).toHaveLength(1);
      tell(true);
      await settle();
      expect(browser.waitsOf(b.fake)).toEqual([]);
    });

    it('takes a write for done when its tab is gone before it ended', async () => {
      const [a, b, c] = [open(), open(), open()].map(listenTo);
      a.changes.begin(['orders'])(true);
      a.changes.begin(['ducks']);
      b.changes.begin(['ponds']);
      await settle();
      a.fake.crash();
      await settle();
      expect(b.heard).toEqual([['orders'], ['ducks']]);
      b.changes.close();
      await settle();
      expect(c.heard).toEqual([['orders'], ['ducks'], ['ponds']]);
    });

    it('takes every table for changed when the page was in the back/forward cache', async () => {
      const [a, b] = [open(), open()].map(listenTo);
      // That is also what a page gets when it loads.
      b.fake.page.dispatchEvent(new Event('pageshow'));
      expect(b.heard).toEqual([]);

      b.fake.page.dispatchEvent(new Event('pagehide'));
      await settle();
      expect(browser.locksOf(b.fake)).toEqual([]);
      a.changes.begin(['orders'])(true);
      await settle();
      expect(b.heard).toEqual([]);
      b.fake.page.dispatchEvent(new Event('pageshow'));
      expect(b.heard).toEqual(['any']);

      a.changes.begin(['orders'])(true);
      await settle();
      expect(b.heard).toEqual(['any', ['orders']]);
    });

    it('hears and says nothing once it is closed', async () => {
      const [a, b] = [open(), open()].map(listenTo);
      b.changes.close();
      a.changes.begin(['orders'])(true);
      b.changes.begin(['ducks'])(true);
      b.fake.page.dispatchEvent(new Event('pageshow'));
      await settle();
      expect([a.heard, b.heard]).toEqual([[], []]);
    });

    it('hears nothing of a write that was under way then, also when its tab crashes', async () => {
      const [a, b] = [open(), open()].map(listenTo);
      a.changes.begin(['orders']);
      await settle();
      b.changes.close();
      a.fake.crash();
      await settle();
      expect(b.heard).toEqual([]);
    });

    it('waits for its own lock before notifying other tabs of a write in progress', async () => {
      const [a, b] = [open(), open()].map(listenTo);
      // Called immediately after tabs.changes(), before a's exclusive lock grant settles.
      const end = a.changes.begin(['orders']);
      await settle();
      expect(b.heard).toEqual([]);
      end(false);
      await settle();
      expect(b.heard).toEqual([]);
    });
  });
});

// Real ones fit where the fakes go.
const _: TabBrowser['locks'] | undefined = undefined as LockManager | undefined;
void _;
