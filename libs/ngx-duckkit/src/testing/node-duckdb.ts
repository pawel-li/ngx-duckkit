import type {
  AsyncDuckDB,
  AsyncDuckDBConnection,
  AsyncPreparedStatement,
} from '@duckdb/duckdb-wasm';
import { asyncDuckDB } from '../../testing/src/lib/async-duckdb';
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
