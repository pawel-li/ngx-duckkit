import type {
  AsyncDuckDB,
  AsyncDuckDBConnection,
  AsyncPreparedStatement,
} from '@duckdb/duckdb-wasm';
import { asyncDuckDB } from '../../testing/src/lib/async-duckdb';
import { duckdbDistFiles, locateDuckDB } from '../../testing/src/lib/engine';
import type { BlockingDuckDB } from '../../testing/src/lib/types';

/*
 * What this repository's own specs use, not published: the engine and the wrapper behind
 * `ngx-duckkit/testing`, with spies. It lets the tests of a file share one database, and check
 * which calls the library makes.
 */

export {
  duckdbDistFiles,
  startBlockingDuckDB,
} from '../../testing/src/lib/engine';
export type { BlockingConnection } from '../../testing/src/lib/types';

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

  const db = asyncDuckDB(blocking);
  const spies: Partial<AsyncDuckDB> = {
    connect: async () => {
      calls.connects++;
      const connection = await db.connect();
      const spied: Partial<AsyncDuckDBConnection> = {
        query: (text: string) => {
          calls.queries.push(text);
          return connection.query(text);
        },
        send: (text: string, allowStreamResult?: boolean) => {
          calls.queries.push(text);
          return connection.send(text, allowStreamResult);
        },
        prepare: async (text: string) => {
          const statement = await connection.prepare(text);
          const spiedStatement: Partial<AsyncPreparedStatement> = {
            query: (...params: unknown[]) => {
              calls.prepared.push({ text, params });
              return statement.query(...params);
            },
            close: () => {
              calls.closedStatements++;
              return statement.close();
            },
          };
          return Object.assign({}, statement, spiedStatement);
        },
        close: () => {
          calls.closedConnections++;
          return connection.close();
        },
      };
      return Object.assign({}, connection, spied);
    },
    terminate: () => {
      calls.terminated = true;
      return db.terminate();
    },
    registerFileBuffer: (name, buffer) => {
      calls.files.add(name);
      return db.registerFileBuffer(name, buffer);
    },
    dropFile: (name) => {
      calls.files.delete(name);
      return db.dropFile(name);
    },
  };
  return { db: Object.assign({}, db, spies), calls };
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
  const { require, dist } = locateDuckDB();
  const { join } = globalThis.process.getBuiltinModule('path');
  const { Worker } = globalThis.process.getBuiltinModule('worker_threads');
  const { AsyncDuckDB, VoidLogger } =
    require('@duckdb/duckdb-wasm/dist/duckdb-node.cjs') as typeof import('@duckdb/duckdb-wasm');
  // Its name from DuckDB 2 on, and before.
  const build = duckdbDistFiles().includes('duckdb-base.wasm') ? 'base' : 'eh';
  const thread = new Worker(WEB_WORKER, {
    eval: true,
    workerData: join(dist, `duckdb-node-${build}.worker.cjs`),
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
  await db.instantiate(join(dist, `duckdb-${build}.wasm`));
  return db;
}
