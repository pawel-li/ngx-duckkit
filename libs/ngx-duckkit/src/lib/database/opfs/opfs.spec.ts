import type { AsyncDuckDB, DuckDBConfig } from '@duckdb/duckdb-wasm';
import { DatabaseTabs } from '../tabs/tabs';
import { opfs } from './opfs';

// OPFS itself is only in a browser: e2e/opfs.spec.ts checks that data is still there.

/** What browsers throw for a file that is open somewhere else. */
const IN_USE = [
  new DOMException(
    "Failed to execute 'createSyncAccessHandle' on 'FileSystemFileHandle': Access Handles cannot be created",
    'NoModificationAllowedError',
  ),
  new DOMException('No modification allowed', 'NoModificationAllowedError'),
  new DOMException('The object is in an invalid state.', 'InvalidStateError'),
  // As it comes from the worker, which may keep only the message.
  new Error('The object is in an invalid state.'),
];

function fakeDb({ version = 'v2.0.1', failures = [] as unknown[] } = {}) {
  const calls: string[] = [];
  const configs: DuckDBConfig[] = [];
  let failing = '';
  const db = {
    getVersion: async () => version,
    open: async (config: DuckDBConfig) => {
      calls.push('open');
      configs.push(config);
      if (failures.length > 0) throw failures.shift();
    },
    connect: async () => ({
      query: async (text: string) => {
        calls.push(text);
        if (failing && text.includes(failing)) throw new Error('disk full');
      },
      close: async () => void calls.push('close'),
    }),
  } as unknown as AsyncDuckDB;
  return { db, calls, configs, failOn: (text: string) => (failing = text) };
}

describe('opfs', () => {
  const getDirectory = vi.fn();

  beforeEach(() => {
    getDirectory.mockReset().mockResolvedValue({});
    vi.stubGlobal('navigator', { storage: { getDirectory } });
    vi.useFakeTimers({ shouldAdvanceTime: true, advanceTimeDelta: 100 });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('opens the file for writing, and keeps the rest of the config', async () => {
    const { db, configs } = fakeDb();
    const query = { castBigIntToDouble: true };
    await opfs('app.db').open(db, { path: 'other.db', accessMode: 2, query });
    expect(configs).toEqual([{ path: 'opfs://app.db', accessMode: 3, query }]);
  });

  it('takes in the log of an earlier page, then writes each change to the file', async () => {
    const { db, calls } = fakeDb();
    await opfs('app.db').open(db, {});
    expect(calls).toEqual([
      'open',
      'CHECKPOINT',
      `SET GLOBAL checkpoint_threshold = '0KB'`,
      'close',
    ]);
  });

  it('fails, and closes its connection, when the file cannot be written', async () => {
    const { db, calls, failOn } = fakeDb();
    failOn('CHECKPOINT');
    await expect(opfs('app.db').open(db, {})).rejects.toThrow('disk full');
    expect(calls.at(-1)).toBe('close');
  });

  it.each(['v1.5.4', '1.29.0', 'v0.10.2'])(
    'refuses DuckDB %s, which loses the data, before it opens anything',
    async (version) => {
      const { db, calls } = fakeDb({ version });
      await expect(opfs('app.db').open(db, {})).rejects.toMatchObject({
        name: 'DuckDBStartError',
        code: 'storage-unsupported',
        message: expect.stringContaining('@duckdb/duckdb-wasm@next'),
      });
      expect(calls).toEqual([]);
    },
  );

  it.each(['v2.0.0', 'v2.1.0-dev12', 'v10.0.0', 'a1b2c3d'])(
    'takes DuckDB %s',
    async (version) => {
      const { db } = fakeDb({ version });
      await expect(opfs('app.db').open(db, {})).resolves.toBeUndefined();
    },
  );

  it('says so when the browser refuses the storage', async () => {
    const cause = new DOMException('denied', 'SecurityError');
    getDirectory.mockRejectedValue(cause);
    const { db, calls } = fakeDb();
    await expect(opfs('app.db').open(db, {})).rejects.toMatchObject({
      code: 'storage-unsupported',
      cause,
    });
    expect(calls).toEqual([]);
  });

  it('says so when the browser has no such storage, as without HTTPS', async () => {
    vi.stubGlobal('navigator', {});
    await expect(opfs('app.db').open(fakeDb().db, {})).rejects.toMatchObject({
      code: 'storage-unsupported',
    });
  });

  it.each(IN_USE)('says that the file is in use: %s', async (failure) => {
    const failures = Array.from({ length: 20 }, () => failure);
    const { db, calls } = fakeDb({ failures });
    await expect(opfs('app.db').open(db, {})).rejects.toMatchObject({
      name: 'DuckDBStartError',
      code: 'storage-in-use',
      message: expect.stringContaining('"app.db"'),
      cause: failure,
    });
    expect(calls).toEqual(Array(5).fill('open'));
  });

  it('waits for a page that is just closing', async () => {
    const { db, calls } = fakeDb({ failures: IN_USE.slice(0, 2) });
    await opfs('app.db').open(db, {});
    expect(calls.slice(0, 4)).toEqual(['open', 'open', 'open', 'CHECKPOINT']);
  });

  it('tries again after a failure that the browser calls transient, then passes it on', async () => {
    const failure = new DOMException(
      'The operation failed for an unknown transient reason (e.g. out of memory).',
      'UnknownError',
    );
    const once = fakeDb({ failures: [failure] });
    await opfs('app.db').open(once.db, {});
    expect(once.calls.slice(0, 3)).toEqual(['open', 'open', 'CHECKPOINT']);

    const always = fakeDb({ failures: Array(20).fill(failure) });
    await expect(opfs('app.db').open(always.db, {})).rejects.toBe(failure);
    expect(always.calls).toEqual(Array(5).fill('open'));
  });

  it('waits longer when tabs share it, as the worker of one that is gone may end later', async () => {
    const { db, calls } = fakeDb({ failures: Array(7).fill(IN_USE[0]) });
    const opening = opfs('app.db', { shared: true }).open(db, {});
    await vi.advanceTimersByTimeAsync(7000);
    await opening;
    expect(calls.slice(0, 9)).toEqual([...Array(8).fill('open'), 'CHECKPOINT']);
  });

  it('has tabs only when they share it', () => {
    expect(opfs('app.db').tabs).toBeUndefined();
    expect(opfs('app.db', {}).tabs).toBeUndefined();
    expect(opfs('app.db', { shared: false }).tabs).toBeUndefined();
    expect(opfs('app.db', { shared: true }).tabs).toBeInstanceOf(DatabaseTabs);
  });

  it('passes any other failure on at once', async () => {
    const failure = new Error('not a DuckDB database file');
    const { db, calls } = fakeDb({ failures: [failure] });
    await expect(opfs('app.db').open(db, {})).rejects.toBe(failure);
    expect(calls).toEqual(['open']);
  });

  it.each(['', '../app.db', 'a/b.db', 'opfs://app.db', '.db', 'a b', 'ą.db'])(
    'does not take %j as a name',
    (name) => {
      expect(() => opfs(name)).toThrow(TypeError);
    },
  );

  it('stops retrying db.open() once the database is detached', async () => {
    let detached = false;
    const failure = IN_USE[0];
    const open = vi.fn(async () => {
      detached = true;
      throw failure;
    });
    const db = {
      getVersion: async () => 'v2.0.1',
      open,
      isDetached: () => detached,
      connect: async () => ({
        query: async () => undefined,
        close: async () => undefined,
      }),
    } as unknown as AsyncDuckDB;
    await expect(opfs('app.db').open(db, {})).rejects.toBe(failure);
    expect(open).toHaveBeenCalledTimes(1);
  });
});
