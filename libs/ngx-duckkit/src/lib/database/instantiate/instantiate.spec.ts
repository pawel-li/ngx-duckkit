import { AsyncDuckDB } from '@duckdb/duckdb-wasm';
import type { Server, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { duckdbDistFiles } from '../../../testing/node-duckdb';
import { DownloadProgress } from '../../core/progress/types';
import { DuckDBStartError } from '../errors/errors';
import {
  ASK_AFTER,
  GIVE_UP_AFTER,
  TRY_AFTER,
  WORKER_FAILURES,
} from './constants';
import {
  instantiateDuckDB,
  selfHostedBundles,
  startDuckDB,
} from './instantiate';
import { DuckDBStorage } from './types';

interface WorkerMessage {
  messageId: number;
  type: string;
  data: unknown;
}

/** Every worker started by the code under test, in order. */
let workers: FakeWorker[];
/** A request type the fake worker answers with an error, as the real one does when it fails. */
let failOn: string | undefined;
/** A request type on which the fake worker dies: an `error` event, and no answer. */
let dieOn: string | undefined;
/** A request type that gets no answer and no event, as when the `.wasm` file does not arrive. */
let silentOn: string | undefined;
/** The blobs handed to `URL.createObjectURL()`, by the URL it returned. */
let blobs: Map<string, Blob>;
/** The URLs handed to `URL.revokeObjectURL()`. */
let revoked: string[];

/**
 * Stands in for the Web Worker that DuckDB-WASM talks to, which jsdom does not have. It answers
 * every request with `OK`, as the real worker does once a request has worked, or with `ERROR`
 * for the request type in `failOn`.
 */
class FakeWorker extends EventTarget {
  readonly messages: WorkerMessage[] = [];
  terminated = false;

  constructor(readonly url: string) {
    super();
    workers.push(this);
  }

  postMessage(message: WorkerMessage): void {
    this.messages.push(message);
    if (message.type === silentOn) return;
    if (message.type === dieOn) {
      // As for a script that does not load: a plain event, with no message.
      queueMicrotask(() => this.dispatchEvent(new Event('error')));
      return;
    }
    const failed = message.type === failOn;
    const data = failed
      ? { name: 'Error', message: `${message.type} failed`, stack: '' }
      : null;
    queueMicrotask(() =>
      this.send(message.messageId, failed ? 'ERROR' : 'OK', data),
    );
  }

  /** Says how much of the `.wasm` file has arrived. */
  progress(bytesLoaded: number, bytesTotal: number): void {
    const now = new Date();
    const data = { startedAt: now, updatedAt: now, bytesLoaded, bytesTotal };
    this.send(this.messages[0].messageId, 'INSTANTIATE_PROGRESS', data);
  }

  send(requestId: number, type: string, data: unknown = null): void {
    this.dispatchEvent(
      new MessageEvent('message', { data: { requestId, type, data } }),
    );
  }

  terminate(): void {
    this.terminated = true;
  }
}

/** A URL resolved against the page, as `instantiateDuckDB()` resolves the bundle's URLs. */
const absolute = (url: string) => new URL(url, document.baseURI).href;

/** The script inside the worker's `blob:` URL. jsdom's `Blob` has no `text()`, so it is read the old way. */
function workerScript(worker: FakeWorker): Promise<string> {
  const blob = blobs.get(worker.url);
  if (!blob) return Promise.reject(new Error(`No blob for ${worker.url}`));
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsText(blob);
  });
}

describe('instantiateDuckDB', () => {
  const { createObjectURL, revokeObjectURL } = URL;

  beforeEach(() => {
    workers = [];
    failOn = undefined;
    dieOn = undefined;
    silentOn = undefined;
    // DuckDB-WASM logs worker errors.
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    blobs = new Map();
    revoked = [];
    vi.stubGlobal('Worker', FakeWorker);
    URL.createObjectURL = (blob: Blob | MediaSource) => {
      const url = `blob:worker-${blobs.size + 1}`;
      blobs.set(url, blob as Blob);
      return url;
    };
    URL.revokeObjectURL = (url: string) => {
      revoked.push(url);
    };
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    URL.createObjectURL = createObjectURL;
    URL.revokeObjectURL = revokeObjectURL;
  });

  describe('extensions', () => {
    /** What ran on connections opened while starting, and `closed` for each that was closed. */
    let ran: string[];
    /** Makes such a query fail. */
    let refuse: Error | undefined;

    beforeEach(() => {
      ran = [];
      refuse = undefined;
      vi.spyOn(AsyncDuckDB.prototype, 'connect').mockImplementation(
        async () =>
          ({
            query: async (text: string) => {
              ran.push(text);
              if (refuse) throw refuse;
            },
            close: async () => void ran.push('closed'),
          }) as never,
      );
    });

    it.each([
      ['duckdb/extensions', 'duckdb/extensions'],
      ['duckdb/extensions/', 'duckdb/extensions'],
      ['/files//', '/files'],
      ["it's here/", "it''s%20here"],
      ['https://cdn.example.com/duckdb/', 'https://cdn.example.com/duckdb'],
    ])('come from the folder %s', async (extensions, folder) => {
      await instantiateDuckDB({ extensions });
      const url = absolute(folder.replace("''", "'")).replace("'", "''");
      expect(ran).toEqual([
        `SET GLOBAL custom_extension_repository = '${url}'`,
        'closed',
      ]);
    });

    it('come from where DuckDB looks by itself without it', async () => {
      await instantiateDuckDB({ config: { path: ':memory:' } });
      expect(ran).toEqual([]);
    });

    it('are set once the database is open, as opening it forgets settings', async () => {
      const open = vi.fn(async () => void ran.push('opened'));
      await instantiateDuckDB({
        extensions: 'ext',
        storage: { open } as unknown as DuckDBStorage,
      });
      expect(ran[0]).toBe('opened');
      expect(ran).toHaveLength(3);
    });

    it('stop the worker when DuckDB refuses the setting', async () => {
      refuse = new Error('unrecognized configuration parameter');
      await expect(
        instantiateDuckDB({ extensions: 'ext' }),
      ).rejects.toMatchObject({ code: 'start-failed', cause: refuse });
      expect(ran.at(-1)).toBe('closed');
      expect(workers[0].terminated).toBe(true);
    });
  });

  it('refuses to start where there is no Web Worker, as on the server', async () => {
    vi.stubGlobal('Worker', undefined);

    await expect(instantiateDuckDB()).rejects.toMatchObject({
      name: 'DuckDBStartError',
      code: 'not-in-browser',
      message: expect.stringMatching(/cannot start on the server/),
    });
  });

  it('starts the worker straight from self-hosted files, so a Content Security Policy needs no blob:', async () => {
    const db = await instantiateDuckDB({
      bundles: selfHostedBundles('assets/duckdb'),
    });

    expect(db).toBeInstanceOf(AsyncDuckDB);
    expect(workers).toHaveLength(1);
    const [worker] = workers;

    // selectBundle() picks the build the runtime supports: `base` in DuckDB 2, `eh`, or `mvp` without exceptions.
    const build = /duckdb-browser-(mvp|eh|base)\.worker\.js$/.exec(
      worker.url,
    )?.[1];
    expect(worker.url).toBe(
      absolute(`assets/duckdb/duckdb-browser-${build}.worker.js`),
    );
    expect(worker.messages.map((m) => [m.type, m.data])).toEqual([
      ['INSTANTIATE', [absolute(`assets/duckdb/duckdb-${build}.wasm`), null]],
    ]);
    expect(blobs.size).toBe(0);
    expect(worker.terminated).toBe(false);
  });

  describe('in a cross-origin isolated page', () => {
    // There DuckDB-WASM takes a build with threads if it is offered one. Under DuckDB 1 that
    // build cannot load extensions, so the defaults must not offer it.
    beforeEach(() => {
      vi.stubGlobal('crossOriginIsolated', true);
    });

    const ONE_THREAD = /duckdb-browser-(eh|base)\.worker\.js/;

    it('would get the build with threads if the bundles had one', async () => {
      // Without this, the two tests below could pass in a runtime that never takes it.
      const { selectBundle } = await import('@duckdb/duckdb-wasm');
      const threads = {
        mainModule: 't.wasm',
        mainWorker: 't.js',
        pthreadWorker: 'p.js',
      };
      // DuckDB-WASM calls it `coi`, and `threads` from DuckDB 2 on.
      const bundles = { ...selfHostedBundles(), coi: threads, threads };

      await expect(selectBundle(bundles)).resolves.toEqual(threads);
    });

    it('runs on one thread with the files from jsDelivr', async () => {
      await instantiateDuckDB();

      expect(await workerScript(workers[0])).toMatch(ONE_THREAD);
      expect(workers[0].messages[0].data).toEqual([expect.any(String), null]);
    });

    it('runs on one thread with self-hosted files', async () => {
      await instantiateDuckDB({ bundles: selfHostedBundles() });

      expect(workers[0].url).toMatch(ONE_THREAD);
      expect(workers[0].messages[0].data).toEqual([expect.any(String), null]);
    });
  });

  it('opens the database with the config, when there is one', async () => {
    await instantiateDuckDB({
      bundles: selfHostedBundles(),
      config: { path: 'opfs://orders.db' },
    });

    expect(workers[0].messages.map((m) => m.type)).toEqual([
      'INSTANTIATE',
      'OPEN',
    ]);
    expect(workers[0].messages[1].data).toEqual({ path: 'opfs://orders.db' });
  });

  it('leaves opening to the storage, which gets the config', async () => {
    const open = vi.fn(async () => undefined);
    const config = { query: { castBigIntToDouble: true } };
    const db = await instantiateDuckDB({
      bundles: selfHostedBundles(),
      config,
      storage: { open },
    });

    expect(open).toHaveBeenCalledExactlyOnceWith(db, config);
    expect(workers[0].messages.map((m) => m.type)).toEqual(['INSTANTIATE']);
  });

  it('shuts the worker down, and keeps the error, when the storage does not open', async () => {
    const error = new DuckDBStartError('storage-in-use', 'in use');
    await expect(
      instantiateDuckDB({
        bundles: selfHostedBundles(),
        storage: { open: () => Promise.reject(error) },
      }),
    ).rejects.toBe(error);
    expect(workers[0].terminated).toBe(true);
  });

  it('loads the files from jsDelivr by default, through a blob that imports the worker script', async () => {
    await instantiateDuckDB();

    const dist = 'https://cdn.jsdelivr.net/npm/@duckdb/duckdb-wasm@';
    const [mainModule] = workers[0].messages[0].data as [string, null];
    expect(mainModule).toMatch(
      /^https:\/\/cdn\.jsdelivr\.net\/npm\/@duckdb\/duckdb-wasm@[^/]+\/dist\/duckdb-(mvp|eh|base)\.wasm$/,
    );
    expect(await workerScript(workers[0])).toMatch(
      new RegExp(
        `^importScripts\\("${dist}[^"]+/duckdb-browser-(mvp|eh|base)\\.worker\\.js"\\);$`,
      ),
    );
    expect(revoked).toEqual([workers[0].url]);
  });

  it('shuts the worker down, and passes the error on, when DuckDB fails to start', async () => {
    failOn = 'INSTANTIATE';

    await expect(
      instantiateDuckDB({ bundles: selfHostedBundles() }),
    ).rejects.toMatchObject({
      name: 'DuckDBStartError',
      code: 'start-failed',
      message: expect.stringMatching(/INSTANTIATE failed/),
      cause: expect.any(Error),
    });
    expect(workers[0].terminated).toBe(true);
  });

  it('shuts the worker down when opening the database fails', async () => {
    failOn = 'OPEN';

    await expect(
      instantiateDuckDB({
        bundles: selfHostedBundles(),
        config: { path: 'opfs://orders.db' },
      }),
    ).rejects.toThrow('OPEN failed');
    expect(workers[0].terminated).toBe(true);
  });

  it.each(['INSTANTIATE', 'OPEN'])(
    'rejects, rather than wait for ever, when the worker dies during %s',
    async (request) => {
      dieOn = request;

      await expect(
        instantiateDuckDB({
          bundles: selfHostedBundles(),
          config: { path: 'opfs://orders.db' },
        }),
      ).rejects.toMatchObject({
        name: 'DuckDBStartError',
        code: 'start-failed',
        message: expect.stringMatching(
          /worker failed: its script did not load/,
        ),
        cause: { code: 'worker-failed' },
      });
      expect(workers[0].terminated).toBe(true);
    },
  );

  // DuckDB-WASM leaves the error of the download inside the worker, so the page hears nothing.
  describe('when the .wasm file does not arrive', () => {
    // The build that runs here: `base` from DuckDB 2 on, and `eh` before.
    const build = duckdbDistFiles().includes('duckdb-base.wasm')
      ? 'base'
      : 'eh';
    const url = absolute(`duckdb/duckdb-${build}.wasm`);
    /** The smallest module there is, and one that ends in the middle of a section. */
    const MODULE = Uint8Array.of(0, 0x61, 0x73, 0x6d, 1, 0, 0, 0);
    const CUT = Uint8Array.of(...MODULE, 1, 5, 1);
    const sentAs = (type: string) => ({ headers: { 'content-type': type } });
    const file = (body: BodyInit | null = MODULE, init: ResponseInit = {}) =>
      new Response(body, { ...sentAs('application/wasm'), ...init });

    /** What the page gets when it asks for the file itself. */
    let answer: () => Response | Promise<Response>;
    /** The signals of the requests that the page made. */
    let asked: AbortSignal[];

    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
      silentOn = 'INSTANTIATE';
      answer = () => file();
      asked = [];
      vi.stubGlobal('fetch', async (asks: string, init: RequestInit) => {
        expect(asks).toBe(url);
        asked.push(init.signal as AbortSignal);
        return answer();
      });
    });

    afterEach(() => vi.useRealTimers());

    const seconds = (count: number) => vi.advanceTimersByTimeAsync(count * 1e3);

    async function start() {
      const settled = vi.fn();
      const started = instantiateDuckDB({ bundles: selfHostedBundles() });
      started.then(settled, settled);
      await vi.waitFor(() =>
        expect(workers.at(-1)?.messages[0]?.type).toBe('INSTANTIATE'),
      );
      const [worker] = workers.slice(-1);
      const finish = () => worker.send(worker.messages[0].messageId, 'OK');
      return { started, settled, worker, finish };
    }

    /** Checks that it failed with this reason and left nothing behind, and gives the error's cause. */
    async function failed(
      { started, worker }: Awaited<ReturnType<typeof start>>,
      reason: RegExp,
    ): Promise<unknown> {
      const error = await started.catch((thrown: unknown) => thrown);
      expect(error).toMatchObject({
        name: 'DuckDBStartError',
        code: 'start-failed',
        message: expect.stringMatching(reason),
      });
      const { message, cause } = error as Error;
      expect(message).toContain(
        `[ngx-duckkit] DuckDB did not load from ${url}: `,
      );
      expect(worker.terminated).toBe(true);
      expect(vi.getTimerCount()).toBe(0);
      return cause;
    }

    it.each([
      [
        'is missing',
        () => file('Not found', { status: 404 }),
        /the server answered with status 404\.$/,
      ],
      [
        "is the app's own page, as from a server of a single-page app",
        () => file('<!doctype html>', sentAs('text/html; charset=utf-8')),
        /the server answered with a web page \(HTML\)/,
      ],
      [
        'has a type that browsers do not run',
        () => file(MODULE, sentAs('application/octet-stream')),
        /sends it as "application\/octet-stream", and browsers take only "application\/wasm"\.$/,
      ],
    ])(
      'rejects soon, and says why, when it %s',
      async (_, response, reason) => {
        answer = response;
        const attempt = await start();
        await seconds(ASK_AFTER - 1);
        expect(asked).toEqual([]);

        await seconds(1);
        await failed(attempt, reason);
        expect(asked).toHaveLength(1);
      },
    );

    it('starts once the file is there, on the next try', async () => {
      answer = () => file(null, { status: 404 });
      const first = await start();
      await seconds(ASK_AFTER);
      await failed(first, /404/);

      silentOn = undefined;
      await expect(
        instantiateDuckDB({ bundles: selfHostedBundles() }),
      ).resolves.toBeInstanceOf(AsyncDuckDB);
      expect(workers.map(({ terminated }) => terminated)).toEqual([
        true,
        false,
      ]);
    });

    it('rejects soon when the browser is offline', async () => {
      vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
      const offline = new TypeError('Failed to fetch');
      answer = () => Promise.reject(offline);
      const attempt = await start();
      await seconds(ASK_AFTER);
      expect(await failed(attempt, /Failed to fetch$/)).toBe(offline);
    });

    it('takes its time when the page gets no answer, as its policy may forbid what that of the worker allows', async () => {
      const refused = new TypeError('Failed to fetch');
      answer = () => Promise.reject(refused);
      const attempt = await start();
      await seconds(TRY_AFTER - 1);
      expect(attempt.settled).not.toHaveBeenCalled();

      await seconds(1);
      expect(await failed(attempt, /Failed to fetch$/)).toBe(refused);
    });

    it('rejects a download that stopped on its way, without another one', async () => {
      const attempt = await start();
      attempt.worker.progress(5_000_000, 35_913_747);
      await seconds(TRY_AFTER - 1);
      expect(attempt.settled).not.toHaveBeenCalled();
      // Asked whether the file is there, and left the file itself alone.
      expect(asked).toHaveLength(1);

      await seconds(1);
      await failed(
        attempt,
        /the download stopped after 5000000 of 35913747 bytes\.$/,
      );
      expect(asked).toHaveLength(1);
    });

    it('says why the connection breaks off, when it does so for the page too', async () => {
      const broken = new TypeError('network error');
      answer = () =>
        file(
          new ReadableStream({
            start: (body) => body.enqueue(MODULE),
            pull: (body) => body.error(broken),
          }),
        );
      const attempt = await start();
      await seconds(TRY_AFTER);
      await failed(attempt, /network error/);
    });

    it('says so when the server has only a part of the file', async () => {
      answer = () => file(CUT);
      const attempt = await start();
      // All that the server says there is.
      attempt.worker.progress(CUT.length, CUT.length);
      await seconds(TRY_AFTER);
      await failed(attempt, /WebAssembly\.compileStreaming\(\): .*end/);
      expect(asked).toHaveLength(1);
    });

    it('never gives up a slow download that moves, nor loads the file a second time', async () => {
      const { settled, worker, started, finish } = await start();
      const read = vi.fn();
      // As when the request is aborted at that moment, of which nobody has to hear.
      const cancel = () => Promise.reject(new Error('aborted'));
      answer = () =>
        file(new ReadableStream({ pull: read, cancel }, { highWaterMark: 0 }));
      for (let part = 1; part <= 40; part++) {
        await seconds(TRY_AFTER - 1);
        worker.progress(part * 1000, 40_000);
      }
      expect(settled).not.toHaveBeenCalled();
      expect(read).not.toHaveBeenCalled();

      finish();
      await expect(started).resolves.toBeInstanceOf(AsyncDuckDB);
      expect(vi.getTimerCount()).toBe(0);
    });

    it('waits for a slow device that compiles the file once it is there', async () => {
      let compiled: (file: Response) => void = () => undefined;
      answer = () => new Promise((resolve) => (compiled = resolve));
      const { settled, worker, started, finish } = await start();
      worker.progress(1000, 1000);
      await seconds(TRY_AFTER - 1);
      expect(asked).toEqual([]);

      // The page needs as long as the worker for the same work.
      await seconds(200);
      compiled(file());
      await seconds(1);
      expect(settled).not.toHaveBeenCalled();
      finish();
      await expect(started).resolves.toBeInstanceOf(AsyncDuckDB);
      expect(asked).toHaveLength(1);
      expect(asked[0].aborted).toBe(true);
    });

    it('gives up a worker that stays silent though the page could load and compile the file', async () => {
      const attempt = await start();
      await seconds(TRY_AFTER);
      await vi.waitFor(() => expect(asked).toHaveLength(2));
      // Until the page has compiled it.
      await new Promise((resolve) => setTimeout(resolve, 50));
      await seconds(TRY_AFTER - 2);
      expect(attempt.settled).not.toHaveBeenCalled();
      await seconds(2);
      await failed(attempt, /the console of the browser may\.$/);
    });

    it('ends also when the server answers nobody', async () => {
      answer = () => new Promise(() => undefined);
      const attempt = await start();
      await seconds(GIVE_UP_AFTER - 1);
      expect(attempt.settled).not.toHaveBeenCalled();
      await seconds(1);
      await failed(attempt, /the console of the browser may\.$/);
      expect(asked.every(({ aborted }) => aborted)).toBe(true);
    });

    it('goes by the worker when it moves on while the page asks', async () => {
      let reply: (response: Response) => void = () => undefined;
      answer = () => new Promise((resolve) => (reply = resolve));
      const { settled, worker, started, finish } = await start();
      await seconds(ASK_AFTER);
      worker.progress(1000, 0);
      reply(file(null, { status: 503 }));
      await seconds(1);
      expect(settled).not.toHaveBeenCalled();
      finish();
      await expect(started).resolves.toBeInstanceOf(AsyncDuckDB);
    });

    it('asks nothing when all goes well', async () => {
      silentOn = undefined;
      await instantiateDuckDB({ bundles: selfHostedBundles() });
      expect(vi.getTimerCount()).toBe(0);
      await seconds(GIVE_UP_AFTER);
      expect(asked).toEqual([]);
    });
  });

  describe('how far the download is', () => {
    /** The bytes of the file, and of what a server sends when it compresses it. */
    const SIZE = 35_913_747;
    const PACKED = 8_000_000;
    const plain = { 'content-length': SIZE };
    const packed = { 'content-length': PACKED, 'content-encoding': 'br' };
    const { createServer } = globalThis.process.getBuiltinModule('http');

    let server: Server;
    /** What the server does with a request, and what it was asked. */
    let answer: (response: ServerResponse) => unknown;
    let asked: string[];
    /** The requests of the page, and what the browser lets it see of their answers. */
    let requests: Promise<Response>[];
    let seen: (response: Response) => Response;
    let told: (DownloadProgress | undefined)[];
    /** Whether anyone looks at what is told. */
    let looks: boolean;

    beforeEach(async () => {
      silentOn = 'INSTANTIATE';
      asked = [];
      requests = [];
      told = [];
      looks = true;
      answer = (response) => response.writeHead(200, plain).end();
      seen = (response) => response;
      server = createServer(({ method, url }, response) => {
        asked.push(`${method} ${url}`);
        answer(response);
      });
      await new Promise<void>((resolve) =>
        server.listen(0, '127.0.0.1', resolve),
      );
      const { fetch } = globalThis;
      vi.stubGlobal('fetch', (url: string, init: RequestInit) => {
        const request = fetch(url, init).then((response) => seen(response));
        requests.push(request);
        return request;
      });
    });

    afterEach(() => {
      server.closeAllConnections();
      server.close();
    });

    const bundles = () => {
      const { port } = server.address() as AddressInfo;
      return selfHostedBundles(`http://127.0.0.1:${port}`);
    };

    async function start() {
      const started = startDuckDB({ bundles: bundles() }, (progress) => {
        told.push(progress);
        return looks;
      });
      await vi.waitFor(() =>
        expect(workers.at(-1)?.messages[0]?.type).toBe('INSTANTIATE'),
      );
      const [worker] = workers.slice(-1);
      const finish = () => {
        worker.send(worker.messages[0].messageId, 'OK');
        return started;
      };
      return { started, worker, finish };
    }

    /** Waits until the page has heard what the server says. */
    async function heard(): Promise<void> {
      await Promise.allSettled(requests);
      await new Promise((resolve) => setTimeout(resolve));
    }

    /** What was told of a download that never has a total. */
    const withoutTotal = (...loaded: number[]) =>
      loaded.map((loaded) => ({ loaded, total: undefined }));

    it('has a total once the server says that it sends the file as it is', async () => {
      const { worker, finish } = await start();
      expect(told).toEqual([]);
      worker.progress(1000, SIZE);
      await heard();
      worker.progress(2000, SIZE);
      worker.progress(SIZE, SIZE);
      await finish();

      expect(told).toStrictEqual([
        { loaded: 1000, total: undefined },
        { loaded: 2000, total: SIZE },
        { loaded: SIZE, total: SIZE },
        undefined,
      ]);
      expect(asked).toEqual([
        expect.stringMatching(/^HEAD \/duckdb-(mvp|eh|base)\.wasm$/),
      ]);
    });

    it('has no total when the server compresses the file, as that one counts other bytes', async () => {
      answer = (response) => response.writeHead(200, packed).end();
      const { worker, finish } = await start();
      worker.progress(1000, PACKED);
      await heard();
      worker.progress(2000, PACKED);
      worker.progress(PACKED + 1, PACKED);
      worker.progress(SIZE, PACKED);
      await finish();

      expect(told).toStrictEqual([
        ...withoutTotal(1000, 2000, PACKED + 1, SIZE),
        undefined,
      ]);
      expect(asked).toHaveLength(1);
    });

    it('has no total, and asks nothing, when the server gives no length', async () => {
      const { worker, finish } = await start();
      worker.progress(1000, 0);
      worker.progress(SIZE, 0);
      await finish();

      expect(told).toStrictEqual([...withoutTotal(1000, SIZE), undefined]);
      expect(requests).toEqual([]);
    });

    it.each<[string, number, (response: ServerResponse) => unknown]>([
      [
        'refuses to say more',
        SIZE,
        (response) => response.writeHead(405).end(),
      ],
      [
        'does not say that it compresses, but gives another length',
        PACKED,
        (response) => response.writeHead(200, plain).end(),
      ],
      [
        'leaves the length out then',
        SIZE,
        (response) => response.writeHead(200).end(),
      ],
      ['hangs up', SIZE, (response) => response.destroy()],
    ])('has no total when the server %s', async (_, total, says) => {
      answer = says;
      const { worker, finish } = await start();
      worker.progress(1000, total);
      await heard();
      worker.progress(2000, total);
      await finish();

      expect(told).toStrictEqual([...withoutTotal(1000, 2000), undefined]);
      expect(asked).toHaveLength(1);
    });

    it.each([
      [
        'does not let the page see',
        'a plain file',
        undefined,
        plain,
        undefined,
      ],
      [
        'does not let the page see',
        'a packed file',
        undefined,
        packed,
        undefined,
      ],
      ['lets the page see', 'a plain file', '*', plain, SIZE],
      ['lets the page see', 'a packed file', '*', packed, undefined],
    ])(
      'from another origin that %s its headers, with %s',
      async (_, __, exposed, headers, total) => {
        answer = (response) => response.writeHead(200, headers).end();
        // As browsers do: they always show the length, and never say that they leave a header out.
        seen = ({ headers }) =>
          Object.defineProperty(
            new Response(null, {
              headers: [
                ...[...headers].filter(
                  ([name]) => exposed || name === 'content-length',
                ),
                ...(exposed
                  ? [['access-control-expose-headers', exposed] as const]
                  : []),
              ] as [string, string][],
            }),
            'type',
            { value: 'cors' },
          );
        const { worker, finish } = await start();
        const length = headers['content-length'];
        worker.progress(1000, length);
        await heard();
        worker.progress(2000, length);
        await finish();

        expect(told).toStrictEqual([
          { loaded: 1000, total: undefined },
          { loaded: 2000, total },
          undefined,
        ]);
      },
    );

    it('loses a total that turns out to be too small', async () => {
      // Compresses the file, and does not say so.
      answer = (response) =>
        response.writeHead(200, { 'content-length': PACKED }).end();
      const { worker, finish } = await start();
      worker.progress(1000, PACKED);
      await heard();
      worker.progress(PACKED, PACKED);
      worker.progress(PACKED + 1, PACKED);
      await finish();

      expect(told).toStrictEqual([
        { loaded: 1000, total: undefined },
        { loaded: PACKED, total: PACKED },
        { loaded: PACKED + 1, total: undefined },
        undefined,
      ]);
    });

    it('does not ask through a service worker, as that of Angular would get the whole file', async () => {
      vi.stubGlobal('navigator', { serviceWorker: { controller: {} } });
      const { worker, finish } = await start();
      worker.progress(1000, SIZE);
      worker.progress(2000, SIZE);
      await finish();

      expect(told).toStrictEqual([...withoutTotal(1000, 2000), undefined]);
      expect(requests).toEqual([]);
    });

    it('has no total in a frame where browsers throw when asked for the service worker', async () => {
      vi.stubGlobal('navigator', {
        get serviceWorker() {
          throw new DOMException('The context is sandboxed', 'SecurityError');
        },
      });
      const { worker, finish } = await start();
      worker.progress(1000, SIZE);
      await heard();
      worker.progress(2000, SIZE);
      await finish();

      expect(told).toStrictEqual([...withoutTotal(1000, 2000), undefined]);
    });

    it('is not told when the worker says nothing, as with a file from the cache', async () => {
      const { finish } = await start();
      await finish();
      expect(told.filter((progress) => progress)).toEqual([]);
      expect(requests).toEqual([]);
    });

    it('does not hold up the start when the server does not answer', async () => {
      answer = () => undefined;
      const { worker, finish } = await start();
      worker.progress(1000, SIZE);
      await vi.waitFor(() => expect(asked).toHaveLength(1));

      await expect(finish()).resolves.toBeInstanceOf(AsyncDuckDB);
      expect(told).toStrictEqual([...withoutTotal(1000), undefined]);
      // Nor is the request left behind.
      await expect(requests[0]).rejects.toMatchObject({ name: 'AbortError' });
    });

    it('is over when the start fails, whatever the worker still says', async () => {
      const { started, worker } = await start();
      const failed = expect(started).rejects.toMatchObject({
        code: 'start-failed',
      });
      worker.progress(1000, SIZE);
      worker.dispatchEvent(new Event('error'));
      worker.progress(2000, SIZE);
      await failed;
      worker.progress(3000, SIZE);

      expect(told.at(-1)).toBeUndefined();
      expect(told.filter((progress) => progress)).toStrictEqual(
        withoutTotal(1000, 2000),
      );
    });

    it('asks nothing until somebody looks', async () => {
      looks = false;
      const { worker, finish } = await start();
      worker.progress(1000, SIZE);
      worker.progress(2000, SIZE);
      expect(requests).toEqual([]);
      looks = true;
      worker.progress(3000, SIZE);
      await heard();
      worker.progress(4000, SIZE);
      await finish();

      expect(told).toStrictEqual([
        ...withoutTotal(1000, 2000, 3000),
        { loaded: 4000, total: SIZE },
        undefined,
      ]);
      expect(asked).toHaveLength(1);
    });

    it('costs nothing when nobody listens', async () => {
      const started = instantiateDuckDB({ bundles: bundles() });
      await vi.waitFor(() => expect(workers[0]?.messages).toHaveLength(1));
      workers[0].progress(1000, SIZE);
      workers[0].send(workers[0].messages[0].messageId, 'OK');
      await started;
      expect(requests).toEqual([]);
    });
  });

  it('reports a worker that dies after the start', async () => {
    const db = await instantiateDuckDB({ bundles: selfHostedBundles() });
    const failure = WORKER_FAILURES.get(db)?.signal;
    expect(failure?.aborted).toBe(false);

    const cause = new Error('out of memory');
    workers[0].dispatchEvent(
      new ErrorEvent('error', { message: 'out of memory', error: cause }),
    );

    expect(failure?.reason).toMatchObject({
      code: 'worker-failed',
      message: expect.stringMatching(/out of memory/),
      cause,
    });
    // Left running, it would keep its memory next to the worker that replaces it.
    expect(workers[0].terminated).toBe(true);
  });

  it('revokes the blob: URL when the browser refuses to create the worker', async () => {
    vi.stubGlobal(
      'Worker',
      class {
        constructor() {
          throw new Error('blocked');
        }
      },
    );

    await expect(instantiateDuckDB()).rejects.toMatchObject({
      code: 'start-failed',
      message: 'blocked',
    });
    expect(revoked).toEqual([...blobs.keys()]);
    expect(revoked).toHaveLength(1);
  });

  it('rejects a bundle without a worker script, before starting a worker', async () => {
    // Those of DuckDB 2 too, which leaves the others out of the type.
    const bundles = {
      mvp: { mainModule: 'duckdb-mvp.wasm', mainWorker: '' },
      eh: { mainModule: 'duckdb-eh.wasm', mainWorker: '' },
      base: { mainModule: 'duckdb-base.wasm', mainWorker: '' },
    };

    await expect(instantiateDuckDB({ bundles })).rejects.toMatchObject({
      code: 'bad-bundle',
      message: expect.stringMatching(/has no worker script/),
    });
    expect(workers).toEqual([]);
  });

  describe('when destroyed during startup', () => {
    it('leaves the tab and starts no worker when destroyed during tabs.join()', async () => {
      const destroyed = new AbortController();
      const leave = vi.fn();
      const open = vi.fn();
      let resolveJoin!: (tab: unknown) => void;
      const tabs = {
        join: vi.fn(
          () =>
            new Promise((resolve) => {
              resolveJoin = resolve;
            }),
        ),
      };
      const started = startDuckDB(
        {
          bundles: selfHostedBundles(),
          storage: { open: vi.fn(), tabs } as unknown as DuckDBStorage,
        },
        undefined,
        destroyed.signal,
      );
      await vi.waitFor(() => expect(tabs.join).toHaveBeenCalled());
      const reason = new Error('destroyed');
      destroyed.abort(reason);
      await expect(started).rejects.toMatchObject({ cause: reason });
      resolveJoin({
        leave,
        open,
        attach: vi.fn(),
        leaving: new AbortController(),
      });
      await new Promise((resolve) => setTimeout(resolve));
      expect(leave).toHaveBeenCalledTimes(1);
      expect(open).not.toHaveBeenCalled();
      expect(workers).toEqual([]);
    });

    it('terminates the worker and leaves the tab when destroyed during storage.open()', async () => {
      const destroyed = new AbortController();
      const leave = vi.fn();
      const openTab = vi.fn();
      const tabs = {
        join: vi.fn(async () => ({
          leave,
          open: openTab,
          attach: vi.fn(),
          leaving: new AbortController(),
        })),
      };
      const openStorage = vi.fn(() => new Promise<void>(() => undefined));
      const started = startDuckDB(
        {
          bundles: selfHostedBundles(),
          storage: { open: openStorage, tabs } as unknown as DuckDBStorage,
        },
        undefined,
        destroyed.signal,
      );
      await vi.waitFor(() => expect(openStorage).toHaveBeenCalled());
      const reason = new Error('destroyed');
      destroyed.abort(reason);
      await expect(started).rejects.toMatchObject({ cause: reason });
      expect(workers[0].terminated).toBe(true);
      expect(leave).toHaveBeenCalledTimes(1);
      expect(openTab).not.toHaveBeenCalled();
    });

    it('terminates the worker when destroyed during db.open()', async () => {
      const destroyed = new AbortController();
      silentOn = 'OPEN';
      const started = startDuckDB(
        {
          bundles: selfHostedBundles(),
          config: { path: 'opfs://orders.db' },
        },
        undefined,
        destroyed.signal,
      );
      await vi.waitFor(() =>
        expect(workers[0]?.messages.some((m) => m.type === 'OPEN')).toBe(true),
      );
      const reason = new Error('destroyed');
      destroyed.abort(reason);
      await expect(started).rejects.toMatchObject({ cause: reason });
      expect(workers[0].terminated).toBe(true);
    });

    it('terminates the worker when destroyed during extension setup', async () => {
      const destroyed = new AbortController();
      const connect = vi
        .spyOn(AsyncDuckDB.prototype, 'connect')
        .mockImplementation(
          async () =>
            ({
              query: () => new Promise(() => undefined),
              close: async () => undefined,
            }) as never,
        );
      const started = startDuckDB(
        { bundles: selfHostedBundles(), extensions: 'ext' },
        undefined,
        destroyed.signal,
      );
      await vi.waitFor(() => expect(connect).toHaveBeenCalled());
      const reason = new Error('destroyed');
      destroyed.abort(reason);
      await expect(started).rejects.toMatchObject({ cause: reason });
      expect(workers[0].terminated).toBe(true);
    });

    it('still calls tab.leave() and preserves the original error if db.terminate() throws', async () => {
      const leave = vi.fn();
      const tabs = {
        join: vi.fn(async () => ({
          leave,
          open: vi.fn(),
          attach: vi.fn(),
          leaving: new AbortController(),
        })),
      };
      const original = new DuckDBStartError('storage-in-use', 'locked');
      vi.spyOn(AsyncDuckDB.prototype, 'terminate').mockRejectedValue(
        new Error('terminate failed'),
      );
      await expect(
        startDuckDB({
          bundles: selfHostedBundles(),
          storage: {
            open: () => Promise.reject(original),
            tabs,
          } as unknown as DuckDBStorage,
        }),
      ).rejects.toBe(original);
      expect(leave).toHaveBeenCalledTimes(1);
    });
  });
});

describe('selfHostedBundles', () => {
  it('points at the files in the folder, with or without a trailing slash', () => {
    expect(selfHostedBundles()).toEqual({
      mvp: {
        mainModule: 'duckdb/duckdb-mvp.wasm',
        mainWorker: 'duckdb/duckdb-browser-mvp.worker.js',
      },
      eh: {
        mainModule: 'duckdb/duckdb-eh.wasm',
        mainWorker: 'duckdb/duckdb-browser-eh.worker.js',
      },
      base: {
        mainModule: 'duckdb/duckdb-base.wasm',
        mainWorker: 'duckdb/duckdb-browser-base.worker.js',
      },
    });
    expect(selfHostedBundles('assets/duckdb')).toEqual(
      selfHostedBundles('assets/duckdb/'),
    );
  });

  it('names files that @duckdb/duckdb-wasm ships', () => {
    const files = duckdbDistFiles();
    const shipped = Object.values(selfHostedBundles())
      .map(({ mainModule, mainWorker }) =>
        [mainModule, mainWorker].map((url) => url.replace(/^duckdb\//, '')),
      )
      .filter((names) => names.every((name) => files.includes(name)));

    // `mvp` and `eh`, or `base` from DuckDB 2 on.
    expect(shipped).toHaveLength(files.includes('duckdb-base.wasm') ? 1 : 2);
  });
});
