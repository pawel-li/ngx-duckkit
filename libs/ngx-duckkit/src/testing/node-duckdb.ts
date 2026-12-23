import type { AsyncDuckDB } from '@duckdb/duckdb-wasm';
import type { ArrowTable } from '../lib/core/rows/types';

/*
 * Test helper, not part of the published library.
 *
 * Specs run in Node (jsdom), where DuckDB-WASM's browser build cannot start: it needs a Web
 * Worker. DuckDB-WASM also ships a synchronous Node build of the same engine; this loads it
 * and wraps it in the async `AsyncDuckDB` API that the library calls, so specs run real SQL.
 *
 * The Angular test builder bundles specs for the browser, so the Node build is loaded at run
 * time with Node's `require` instead of an `import` the bundler would try to resolve.
 */

interface BlockingStatement {
  query(...params: unknown[]): ArrowTable;
  close(): void;
}

export interface BlockingConnection {
  send(text: string): unknown;
  query(text: string): ArrowTable;
  prepare(text: string): BlockingStatement;
  close(): void;
}

interface BlockingDuckDB {
  instantiate(): Promise<unknown>;
  connect(): BlockingConnection;
  registerFileBuffer(name: string, buffer: Uint8Array): void;
  dropFile(name: string): void;
}

interface DuckDBNodeModule {
  createDuckDB(
    bundles: unknown,
    logger: unknown,
    runtime: unknown,
  ): Promise<BlockingDuckDB>;
  VoidLogger: new () => unknown;
  NODE_RUNTIME: unknown;
}

/** Node's `require`, `path` and `fs`, reached at run time so the bundler leaves them alone. */
function node() {
  const { process } = globalThis;
  return {
    require: process
      .getBuiltinModule('module')
      .createRequire(`${process.cwd()}/`),
    path: process.getBuiltinModule('path'),
    fs: process.getBuiltinModule('fs'),
    Worker: process.getBuiltinModule('worker_threads').Worker,
  };
}

/** The folder of `@duckdb/duckdb-wasm` that holds its `.wasm` and worker files. */
function duckdbDist(): string {
  const { require, path } = node();
  return path.dirname(
    require.resolve('@duckdb/duckdb-wasm/dist/duckdb-mvp.wasm'),
  );
}

/** The names of the files that `@duckdb/duckdb-wasm` ships in its `dist` folder. */
export function duckdbDistFiles(): string[] {
  return node().fs.readdirSync(duckdbDist());
}

/** Starts DuckDB's synchronous Node build: about 0.3 s, so share one per spec file. */
export async function startBlockingDuckDB(): Promise<BlockingDuckDB> {
  const { require, path } = node();
  const duckdb =
    require('@duckdb/duckdb-wasm/dist/duckdb-node-blocking.cjs') as DuckDBNodeModule;
  const dist = duckdbDist();
  const bundles = {
    mvp: { mainModule: path.join(dist, 'duckdb-mvp.wasm'), mainWorker: '' },
    eh: { mainModule: path.join(dist, 'duckdb-eh.wasm'), mainWorker: '' },
  };

  const db = await duckdb.createDuckDB(
    bundles,
    new duckdb.VoidLogger(),
    duckdb.NODE_RUNTIME,
  );
  await db.instantiate();
  return db;
}

/** Spies on what the library does with a {@link nodeDuckDB}. */
export interface NodeDuckDBCalls {
  readonly queries: string[];
  readonly prepared: { text: string; params: unknown[] }[];
  connects: number;
  closedStatements: number;
  closedConnections: number;
  /** The files registered and not dropped yet. */
  readonly files: Set<string>;
  terminated: boolean;
}

/**
 * Wraps a blocking Node DuckDB in the async API of `AsyncDuckDB`, for `provideDuckDB({ instantiate })`.
 * Each call to `connect()` opens a new connection on the shared database.
 */
export function nodeDuckDB(blocking: BlockingDuckDB): {
  db: AsyncDuckDB;
  calls: NodeDuckDBCalls;
} {
  const calls: NodeDuckDBCalls = {
    queries: [],
    prepared: [],
    connects: 0,
    closedStatements: 0,
    closedConnections: 0,
    files: new Set(),
    terminated: false,
  };

  const connect = async () => {
    calls.connects++;
    const connection = blocking.connect();
    return {
      query: async (text: string) => {
        calls.queries.push(text);
        return connection.query(text);
      },
      send: async (text: string) => {
        calls.queries.push(text);
        return connection.send(text);
      },
      prepare: async (text: string) => {
        const statement = connection.prepare(text);
        return {
          query: async (...params: unknown[]) => {
            calls.prepared.push({ text, params });
            return statement.query(...params);
          },
          close: async () => {
            calls.closedStatements++;
            statement.close();
          },
        };
      },
      close: async () => {
        calls.closedConnections++;
        connection.close();
      },
    };
  };

  const terminate = async () => {
    calls.terminated = true;
  };

  const registerFileBuffer = async (name: string, buffer: Uint8Array) => {
    calls.files.add(name);
    blocking.registerFileBuffer(name, buffer);
  };

  const dropFile = async (name: string) => {
    calls.files.delete(name);
    blocking.dropFile(name);
  };

  return {
    db: {
      connect,
      terminate,
      registerFileBuffer,
      dropFile,
    } as unknown as AsyncDuckDB,
    calls,
  };
}

/** Gives a thread of Node what DuckDB's worker script expects of a Web Worker. */
const WEB_WORKER = `
  const { parentPort, workerData } = require('worker_threads');
  globalThis.postMessage = (data, transfer) => parentPort.postMessage(data, transfer);
  parentPort.on('message', (data) => globalThis.onmessage({ data }));
  require(workerData);`;

/**
 * Starts DuckDB in a worker, with DuckDB-WASM's own async API, for what {@link nodeDuckDB} cannot
 * show: what happens while a query runs. End it with `terminate()`.
 */
export async function startWorkerDuckDB(): Promise<AsyncDuckDB> {
  const { require, path, Worker } = node();
  const { AsyncDuckDB, VoidLogger } =
    require('@duckdb/duckdb-wasm/dist/duckdb-node.cjs') as typeof import('@duckdb/duckdb-wasm');
  const dist = duckdbDist();
  const thread = new Worker(WEB_WORKER, {
    eval: true,
    workerData: path.join(dist, 'duckdb-node-eh.worker.cjs'),
    // It prints every error that it also sends.
    stdout: true,
    stderr: true,
  });
  const worker = {
    postMessage: (data: unknown, transfer: ArrayBuffer[]) =>
      thread.postMessage(data, transfer),
    terminate: () => void thread.terminate(),
    addEventListener: (type: string, listen: (event: unknown) => void) =>
      thread.on(type, (data: unknown) =>
        listen(type === 'message' ? { data } : data),
      ),
    removeEventListener: () => undefined,
  };
  const db = new AsyncDuckDB(new VoidLogger(), worker as unknown as Worker);
  await db.instantiate(path.join(dist, 'duckdb-eh.wasm'));
  return db;
}
