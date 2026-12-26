import type { AsyncDuckDB, AsyncDuckDBConnection } from '@duckdb/duckdb-wasm';
import { tableToRows } from 'ngx-duckkit';
import { createRequire } from 'node:module';
import * as childProcess from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { asyncDuckDB } from './async-duckdb';
import { returnEngine, startBlockingDuckDB, takeEngine } from './engine';
import type { BlockingDuckDB } from './types';

const require = createRequire(`${process.cwd()}/`);

// Starting DuckDB takes seconds on a busy machine.
vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

describe('asyncDuckDB', () => {
  let engine: BlockingDuckDB;
  let db: AsyncDuckDB;
  let connection: AsyncDuckDBConnection;

  const rows = async (text: string) =>
    tableToRows(await connection.query(text));

  beforeEach(async () => {
    engine = await takeEngine();
    db = asyncDuckDB(engine);
    connection = await db.connect();
  });

  afterEach(async () => {
    await db.terminate();
    returnEngine(engine);
  });

  it('has every method of DuckDB-WASM, or says that it does not', async () => {
    const real = require('@duckdb/duckdb-wasm/dist/duckdb-node.cjs');
    const methods = (type: { prototype: object }) =>
      Object.entries(Object.getOwnPropertyDescriptors(type.prototype))
        .filter(
          ([name, { value }]) =>
            typeof value === 'function' && name !== 'constructor',
        )
        .map(([name]) => name);
    // Not in its type definitions, or marked private or protected there.
    const internal = [
      'attach',
      'postTask',
      'onMessage',
      'onError',
      'onClose',
      '_runQueryAsync',
      '_startPendingQueryAsync',
      'shouldOPFSFileHandling',
      'registerOPFSFileFromSQL',
    ];
    const missing = (type: { prototype: object }, wrapper: object) =>
      methods(type).filter(
        (name) => !(name in wrapper) && !internal.includes(name),
      );

    expect(missing(real.AsyncDuckDB, db)).toEqual([]);
    expect(missing(real.AsyncDuckDBConnection, connection)).toEqual([]);
    expect(
      missing(
        real.AsyncPreparedStatement,
        await connection.prepare('SELECT 1'),
      ),
    ).toEqual([]);
  });

  it('names a method it does not support, and what to use instead', () => {
    expect(() => db.registerFileURL('a.csv', '/a.csv', 4, false)).toThrow(
      'AsyncDuckDB.registerFileURL() is not available in ngx-duckkit/testing. Read the file and pass its bytes to registerFileBuffer()',
    );
    expect(() => connection.useUnsafe(() => 1)).toThrow(
      'AsyncDuckDBConnection.useUnsafe() is not available',
    );
  });

  it('reads registered files until they are dropped', async () => {
    await db.registerFileText('text.csv', 'id\n1');
    await db.registerFileBuffer(
      'buffer.csv',
      new TextEncoder().encode('id\n2'),
    );
    expect(await rows(`FROM 'text.csv'`)).toEqual([{ id: 1 }]);
    expect(await rows(`FROM 'buffer.csv'`)).toEqual([{ id: 2 }]);
    expect(
      new TextDecoder().decode(await db.copyFileToBuffer('text.csv')),
    ).toBe('id\n1');

    await db.dropFile('text.csv');
    await expect(rows(`FROM 'text.csv'`)).rejects.toThrow('No files found');
    expect(await rows(`FROM 'buffer.csv'`)).toEqual([{ id: 2 }]);
    await db.dropFiles();
    await expect(rows(`FROM 'buffer.csv'`)).rejects.toThrow('No files found');
  });

  it('reads a File given to registerFileHandle()', async () => {
    const register = (handle: unknown) =>
      db.registerFileHandle('picked.csv', handle, 2, true);
    await register(new File(['id\n4'], 'picked.csv'));
    expect(await rows(`FROM 'picked.csv'`)).toEqual([{ id: 4 }]);
    await expect(register({})).rejects.toThrow('takes a File or a Blob');
  });

  it('has registered a File before what is sent after it, as a worker does', async () => {
    const register = (id: number) =>
      db.registerFileHandle(
        'picked.csv',
        new File([`id\n${id}`], 'a'),
        2,
        true,
      );
    // None of these waits for the one before.
    const registered = [register(1)];
    const first = rows(`FROM 'picked.csv'`);
    registered.push(register(2));
    const second = rows(`FROM 'picked.csv'`);
    const dropped = db.dropFile('picked.csv');
    const third = rows(`FROM 'picked.csv'`);
    await expect(third).rejects.toThrow('No files found');
    expect([await first, await second]).toEqual([[{ id: 1 }], [{ id: 2 }]]);
    await Promise.all([...registered, dropped]);
  });

  it('goes on after a File that cannot be read', async () => {
    const file = Object.assign(new File(['id\n1'], 'gone.csv'), {
      arrayBuffer: () => Promise.reject(new Error('It is gone.')),
    });
    const registered = db.registerFileHandle('gone.csv', file, 2, true);
    const after = rows('SELECT 1 AS one');
    await expect(registered).rejects.toThrow('It is gone.');
    expect(await after).toEqual([{ one: 1 }]);
  });

  it('does not register a file into a returned engine when terminated while reading', async () => {
    let finishRead!: (buffer: ArrayBuffer) => void;
    const slowFile = Object.assign(new File(['id\n9'], 'late.csv'), {
      arrayBuffer: () =>
        new Promise<ArrayBuffer>((resolve) => {
          finishRead = resolve;
        }),
    });
    const pending = db.registerFileHandle('late.csv', slowFile, 2, true);
    await vi.waitFor(() => expect(finishRead).toBeDefined());
    await db.terminate();
    returnEngine(engine);

    finishRead(new TextEncoder().encode('id\n9').buffer);
    await expect(pending).rejects.toThrow('This test database was shut down');

    const reused = await takeEngine();
    expect(reused).toBe(engine);
    const nextDb = asyncDuckDB(reused);
    const nextConn = await nextDb.connect();
    await expect(nextConn.query(`FROM 'late.csv'`)).rejects.toThrow(
      'No files found',
    );
    await nextDb.terminate();
    engine = reused;
  });

  it('inserts Arrow tables and CSV files', async () => {
    const { tableFromArrays, tableToIPC } = await import('apache-arrow');
    const table = tableFromArrays({ id: Int32Array.of(1, 2) });
    await connection.insertArrowFromIPCStream(tableToIPC(table, 'stream'), {
      name: 'arrow',
    });
    expect(() => connection.insertArrowTable(table, { name: 'arrow' })).toThrow(
      'insertArrowFromIPCStream(tableToIPC(table',
    );
    expect(await rows('FROM arrow')).toEqual([{ id: 1 }, { id: 2 }]);

    await db.registerFileText('a.csv', 'id\n3');
    await connection.insertCSVFromPath('a.csv', { name: 'csv' });
    expect(await rows('FROM csv')).toEqual([{ id: 3 }]);
  });

  it('streams results with send()', async () => {
    let count = 0;
    for await (const batch of await connection.send('FROM range(5000)', true))
      count += batch.numRows;
    expect(count).toBe(5000);
  });

  it('rejects calls on a closed connection', async () => {
    await connection.close();
    await connection.close();
    await expect(rows('SELECT 1')).rejects.toThrow('connection was closed');
  });

  it('closes every remaining connection when one close() throws during terminate()', async () => {
    const first = {
      close: vi.fn(() => {
        throw new Error('close boom');
      }),
    };
    const second = { close: vi.fn() };
    let next = 0;
    const fake = {
      connect: () => (next++ === 0 ? first : second),
    } as unknown as BlockingDuckDB;
    const wrapper = asyncDuckDB(fake);
    await wrapper.connect();
    await wrapper.connect();

    await expect(wrapper.terminate()).rejects.toThrow('close boom');
    expect(first.close).toHaveBeenCalledTimes(1);
    expect(second.close).toHaveBeenCalledTimes(1);
  });

  it('keeps an engine for the next test, but not one that crashed', async () => {
    const other = await startBlockingDuckDB();
    returnEngine(other);
    expect(await takeEngine()).toBe(other);

    vi.spyOn(other, 'getVersion').mockImplementation(() => {
      throw new WebAssembly.RuntimeError('unreachable');
    });
    await expect(asyncDuckDB(other).getVersion()).rejects.toThrow(
      'unreachable',
    );
    returnEngine(other);
    const next = await takeEngine();
    expect(next).not.toBe(other);
    returnEngine(next);
  });

  describe('extensions', () => {
    const query = `FROM read_json('orders.json')`;
    beforeEach(() => db.registerFileText('orders.json', '[{"id": 1}]'));

    it('loads the JSON and Parquet readers', async () => {
      const { XMLHttpRequest } = globalThis;
      expect(await rows(query)).toEqual([{ id: 1 }]);
      await connection.query('LOAD parquet');
      expect(globalThis.XMLHttpRequest).toBe(XMLHttpRequest);
    }, 60_000);

    it('gives an error when one cannot be downloaded, and goes on', async () => {
      const home = mkdtempSync(join(tmpdir(), 'ngx-duckkit-'));
      vi.stubEnv('HOME', home).stubEnv('USERPROFILE', home);
      const spawn = vi
        .spyOn(
          process.getBuiltinModule('child_process') as typeof childProcess,
          'spawnSync',
        )
        .mockReturnValue({
          status: 1,
          stdout: Buffer.alloc(0),
          stderr: Buffer.from('getaddrinfo ENOTFOUND'),
        } as never);
      try {
        await expect(rows(query)).rejects.toThrow(
          /DuckDB could not load https:.*json.*: getaddrinfo ENOTFOUND/,
        );
        expect(await rows('SELECT 1 AS one')).toEqual([{ one: 1 }]);
      } finally {
        spawn.mockRestore();
        vi.unstubAllEnvs();
        rmSync(home, { recursive: true });
      }
    });
  });
});
