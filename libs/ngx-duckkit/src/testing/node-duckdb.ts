import type {
  AsyncDuckDB,
  AsyncDuckDBConnection,
  AsyncPreparedStatement,
} from '@duckdb/duckdb-wasm';
import { asyncDuckDB } from '../../testing/src/lib/async-duckdb';
import { duckdbDistFiles, locateDuckDB } from '../../testing/src/lib/engine';
import type { BlockingDuckDB } from '../../testing/src/lib/types';
import { WORKER_FAILURES } from '../lib/database/instantiate/constants';

/*
 * What this repository's own specs use, not published: the engine and the wrapper behind
 * `ngx-duckkit/testing`, with spies. It lets the tests of a file share one database, and check
 * which calls the library makes.
 */

export {
  duckdbDistFiles,
  startBlockingDuckDB,
} from '../../testing/src/lib/engine';
export { DatabaseTabs } from '../lib/database/tabs/tabs';
export { fakeBrowser } from './tabs';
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
    registerFileHandle: (name, handle, protocol, directIO) => {
      calls.files.add(name);
      return db.registerFileHandle(name, handle, protocol, directIO);
    },
    dropFile: (name) => {
      calls.files.delete(name);
      return db.dropFile(name);
    },
  };
  return { db: Object.assign({}, db, spies), calls };
}

/** Has the library take a database for one whose worker fails once a test aborts this. */
export function workerFailure(db: AsyncDuckDB): AbortController {
  const failure = new AbortController();
  WORKER_FAILURES.set(db, failure);
  return failure;
}

/** Gives a thread of Node what DuckDB's worker script expects of a Web Worker. */
const WEB_WORKER = `
  const { parentPort, workerData } = require('worker_threads');
  globalThis.postMessage = (data, transfer) => parentPort.postMessage(data, transfer);
  parentPort.on('message', (data) => globalThis.onmessage({ data }));
  require(workerData);`;

/** Runs DuckDB's worker script in a thread, with the file that it instantiates. */
function startThread() {
  const { dist } = locateDuckDB();
  const { join } = globalThis.process.getBuiltinModule('path');
  const { Worker } = globalThis.process.getBuiltinModule('worker_threads');
  // Its name from DuckDB 2 on, and before.
  const build = duckdbDistFiles().includes('duckdb-base.wasm') ? 'base' : 'eh';
  const thread = new Worker(WEB_WORKER, {
    eval: true,
    workerData: join(dist, `duckdb-node-${build}.worker.cjs`),
    // It prints every error that it also sends.
    stdout: true,
    stderr: true,
  });
  return { thread, wasm: join(dist, `duckdb-${build}.wasm`) };
}

/**
 * Starts DuckDB in a worker, with DuckDB-WASM's own async API, for what {@link nodeDuckDB} cannot
 * show: what happens while a query runs. End it with `terminate()`.
 */
export async function startWorkerDuckDB(): Promise<AsyncDuckDB> {
  const { AsyncDuckDB, VoidLogger } = locateDuckDB().require(
    '@duckdb/duckdb-wasm/dist/duckdb-node.cjs',
  ) as typeof import('@duckdb/duckdb-wasm');
  const { thread, wasm } = startThread();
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
  await db.instantiate(wasm);
  return db;
}

interface WorkerRequest {
  readonly messageId: number;
  readonly type: string;
  readonly data: unknown;
}

interface Answer {
  readonly type: string;
  readonly data: unknown;
}

/** What `AsyncDuckDB` uses of a `Worker`. */
interface StandInWorker extends EventTarget {
  postMessage(request: WorkerRequest, transfer: ArrayBuffer[]): void;
  terminate(): void;
}

/** A database that is there from one visit to the next, as in a file. */
export interface KeptDuckDB {
  /**
   * What the browser has as `Worker`, for `instantiateDuckDB()` to start. A page that ends one
   * leaves the database as it is, but for what it has not committed, and the next one goes on
   * with it.
   */
  readonly Worker: new (url: string) => StandInWorker;
  /** Empties the database. */
  reset(): Promise<void>;
  end(): Promise<unknown>;
}

export function keepDuckDB(): KeptDuckDB {
  const { thread, wasm } = startThread();
  /** Who gets the answer to each request that the thread has. */
  const waiting = new Map<number, (answer: Answer) => void>();
  let requests = 0;
  const send = (
    { type, data }: Omit<WorkerRequest, 'messageId'>,
    answer: (answer: Answer) => void,
    transfer: ArrayBuffer[] = [],
  ) => {
    const messageId = ++requests;
    waiting.set(messageId, answer);
    thread.postMessage({ messageId, type, data }, transfer);
  };
  thread.on('message', (answer: Answer & { requestId: number }) => {
    waiting.get(answer.requestId)?.(answer);
    waiting.delete(answer.requestId);
  });
  const ready = new Promise<void>((resolve) =>
    send({ type: 'INSTANTIATE', data: [wasm, null] }, () => resolve()),
  );

  const disconnect = (connection: unknown) =>
    send({ type: 'DISCONNECT', data: connection }, () => undefined);

  class KeptWorker extends EventTarget implements StandInWorker {
    readonly #connections = new Set<unknown>();
    #ended = false;

    postMessage(request: WorkerRequest, transfer: ArrayBuffer[]): void {
      // Twice would free the memory of another one.
      if (request.type === 'DISCONNECT') this.#connections.delete(request.data);
      const answer = (data: Answer) => {
        if (data.type === 'CONNECTION_INFO') {
          if (this.#ended) disconnect(data.data);
          else this.#connections.add(data.data);
        }
        // A page that is gone gets no answer, though what it asked for goes on.
        if (this.#ended) return;
        const event = new MessageEvent('message', {
          data: { ...data, requestId: request.messageId },
        });
        this.dispatchEvent(event);
      };
      if (request.type === 'INSTANTIATE')
        void ready.then(() => answer({ type: 'OK', data: null }));
      else send(request, answer, transfer);
    }

    terminate(): void {
      if (this.#ended) return;
      this.#ended = true;
      for (const connection of this.#connections) disconnect(connection);
    }
  }

  return {
    Worker: KeptWorker,
    reset: async () => {
      await ready;
      await new Promise<void>((resolve) =>
        send({ type: 'RESET', data: null }, () => resolve()),
      );
    },
    end: () => thread.terminate(),
  };
}
