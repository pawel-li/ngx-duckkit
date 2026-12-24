import { AsyncDuckDB } from '@duckdb/duckdb-wasm';
import { duckdbDistFiles } from '../../../testing/node-duckdb';
import { DuckDBStartError } from '../errors/errors';
import { WORKER_FAILURES } from './constants';
import { instantiateDuckDB, selfHostedBundles } from './instantiate';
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
      this.dispatchEvent(
        new MessageEvent('message', {
          data: {
            requestId: message.messageId,
            type: failed ? 'ERROR' : 'OK',
            data,
          },
        }),
      ),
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

  it('reports a worker that dies after the start', async () => {
    const db = await instantiateDuckDB({ bundles: selfHostedBundles() });
    const failure = WORKER_FAILURES.get(db);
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
