import type {
  AsyncDuckDB,
  AsyncDuckDBConnection,
  AsyncPreparedStatement,
} from '@duckdb/duckdb-wasm';
import { discardEngine } from './engine';
import { withExtensions } from './extensions';
import type {
  BlockingConnection,
  BlockingDuckDB,
  BlockingStatement,
} from './types';

const USE_BUFFER =
  'Read the file and pass its bytes to registerFileBuffer(), or its text to registerFileText().';
const USE_CONNECTION = 'Use a connection from connect().';
const NEW_DATABASE = 'Each test gets a new database with the default settings.';

/** The methods of `AsyncDuckDB` that a test database does not have, and what to do instead. */
const UNSUPPORTED_DATABASE = {
  registerFileURL: USE_BUFFER,
  registerOPFSFileName: USE_BUFFER,
  copyFileToPath: 'Use copyFileToBuffer().',
  collectFileStatistics: '',
  exportFileStatistics: '',
  open: NEW_DATABASE,
  reset: NEW_DATABASE,
  instantiate: NEW_DATABASE,
  detach: 'It has no worker.',
  connectInternal: USE_CONNECTION,
  disconnect: USE_CONNECTION,
  runQuery: USE_CONNECTION,
  startPendingQuery: USE_CONNECTION,
  pollPendingQuery: USE_CONNECTION,
  cancelPendingQuery: USE_CONNECTION,
  fetchQueryResults: USE_CONNECTION,
  getTableNames: USE_CONNECTION,
  createPrepared: USE_CONNECTION,
  closePrepared: USE_CONNECTION,
  runPrepared: USE_CONNECTION,
  sendPrepared: USE_CONNECTION,
  insertArrowFromIPCStream: USE_CONNECTION,
  insertCSVFromPath: USE_CONNECTION,
  insertJSONFromPath: USE_CONNECTION,
} satisfies Partial<Record<keyof AsyncDuckDB, string>>;

const UNSUPPORTED_CONNECTION = {
  useUnsafe: '',
  // DuckDB's Node build has its own copy of Apache Arrow, which reads another copy's table as empty.
  insertArrowTable:
    "Use insertArrowFromIPCStream(tableToIPC(table, 'stream'), options).",
} satisfies Partial<Record<keyof AsyncDuckDBConnection, string>>;

/** Methods that throw an error that names them, in place of `undefined is not a function`. */
function unsupported(
  owner: string,
  methods: Record<string, string>,
): Record<string, () => never> {
  return Object.fromEntries(
    Object.entries(methods).map(([name, instead]) => [
      name,
      () => {
        throw new Error(
          `[ngx-duckkit] ${owner}.${name}() is not available in ngx-duckkit/testing. ${instead}`.trim(),
        );
      },
    ]),
  );
}

/** Runs a call on the blocking database, and gives its result or its error as a promise. */
type Call = <T>(task: () => T | Promise<T>) => Promise<T>;

/**
 * Wraps a blocking DuckDB in the async API of `AsyncDuckDB`, for `provideDuckDB({ instantiate })`.
 *
 * `terminate()` closes the connections opened through the wrapper, and any later call rejects.
 * The blocking database itself goes on, for whoever started it.
 */
export function asyncDuckDB(
  blocking: BlockingDuckDB,
  extensions?: string,
): AsyncDuckDB {
  const connections = new Set<() => void>();
  let terminated = false;
  /** Until the files given to `registerFileHandle()` are read. */
  let reading: Promise<unknown> | undefined;

  const call: Call = async (task) => {
    // A worker takes what it is sent in order, so what comes after a file finds it.
    if (reading) await reading;
    if (terminated)
      throw new Error(
        '[ngx-duckkit] This test database was shut down, with its injector or by terminate().',
      );
    try {
      return await withExtensions(task, extensions);
    } catch (error) {
      if (error instanceof WebAssembly.RuntimeError) discardEngine(blocking);
      throw error;
    }
  };

  const db = {
    ...unsupported('AsyncDuckDB', UNSUPPORTED_DATABASE),
    connect: () =>
      call(() => {
        const connection = blocking.connect();
        // A reader from send() reads on by itself, past the checks of `call`.
        const fetchQueryResults = (id: number) => {
          if (!connections.has(close))
            throw new Error('[ngx-duckkit] This connection was closed.');
          return blocking.fetchQueryResults(id);
        };
        Object.assign(connection, {
          _bindings: Object.create(blocking, {
            fetchQueryResults: { value: fetchQueryResults },
          }),
        });
        const close = () => {
          if (connections.delete(close)) connection.close();
        };
        connections.add(close);
        const callOpen: Call = (task) =>
          call(() => {
            if (!connections.has(close))
              throw new Error('[ngx-duckkit] This connection was closed.');
            return task();
          });
        return asyncConnection(db, connection, callOpen, close);
      }),
    terminate: async () => {
      terminated = true;
      let firstError: unknown;
      let hasError = false;
      for (const close of [...connections]) {
        try {
          close();
        } catch (error) {
          if (!hasError) {
            firstError = error;
            hasError = true;
          }
        }
      }
      if (hasError) throw firstError;
    },
    isDetached: () => terminated,
    ping: () => call(() => null),
    getVersion: () => call(() => blocking.getVersion()),
    getFeatureFlags: () => call(() => blocking.getFeatureFlags()),
    tokenize: (text: string) => call(() => blocking.tokenize(text)),
    registerFileText: (name: string, text: string) =>
      call(() => blocking.registerFileText(name, text)),
    registerFileBuffer: (name: string, buffer: Uint8Array) =>
      call(() => blocking.registerFileBuffer(name, buffer)),
    registerFileHandle: (name: string, handle: unknown) => {
      const registered = call(async () => {
        if (!(handle instanceof Blob))
          throw new Error(
            '[ngx-duckkit] In ngx-duckkit/testing, registerFileHandle() takes a File or a Blob.',
          );
        const bytes = await bytesOf(handle);
        if (terminated)
          throw new Error(
            '[ngx-duckkit] This test database was shut down, with its injector or by terminate().',
          );
        blocking.registerFileBuffer(name, bytes);
      });
      const read = registered.catch(() => undefined);
      reading = read;
      void read.then(() => {
        if (reading === read) reading = undefined;
      });
      return registered;
    },
    registerEmptyFileBuffer: (name: string) =>
      call(() => blocking.registerFileBuffer(name, new Uint8Array())),
    dropFile: (name: string) => call(() => blocking.dropFile(name)),
    dropFiles: (names?: string[]) => call(() => blocking.dropFiles(names)),
    flushFiles: () => call(() => blocking.flushFiles()),
    copyFileToBuffer: (name: string) =>
      call(() => blocking.copyFileToBuffer(name)),
    globFiles: (path: string) => call(() => blocking.globFiles(path)),
  } as unknown as AsyncDuckDB;
  return db;
}

function asyncConnection(
  bindings: AsyncDuckDB,
  connection: BlockingConnection,
  call: Call,
  close: () => void,
): AsyncDuckDBConnection {
  return {
    ...unsupported('AsyncDuckDBConnection', UNSUPPORTED_CONNECTION),
    bindings,
    query: (text: string) => call(() => connection.query(text)),
    send: (text: string, allowStreamResult?: boolean) =>
      call(() => connection.send(text, allowStreamResult)),
    cancelSent: () => call(() => connection.cancelSent()),
    getTableNames: (text: string) => call(() => connection.getTableNames(text)),
    prepare: (text: string) =>
      call(() => asyncStatement(connection.prepare(text), call)),
    insertArrowFromIPCStream: (buffer: Uint8Array, options: unknown) =>
      call(() => connection.insertArrowFromIPCStream(buffer, options)),
    insertCSVFromPath: (path: string, options: unknown) =>
      call(() => connection.insertCSVFromPath(path, options)),
    insertJSONFromPath: (path: string, options: unknown) =>
      call(() => connection.insertJSONFromPath(path, options)),
    // Closing twice, or after terminate(), does nothing.
    close: async () => close(),
  } as unknown as AsyncDuckDBConnection;
}

function asyncStatement(
  statement: BlockingStatement,
  call: Call,
): AsyncPreparedStatement {
  return {
    query: (...params: unknown[]) => call(() => statement.query(...params)),
    send: (...params: unknown[]) => call(() => statement.send(...params)),
    close: () => call(() => statement.close()),
  } as unknown as AsyncPreparedStatement;
}

/** The content of a file. jsdom has no `Blob.arrayBuffer()`, only `FileReader`. */
async function bytesOf(file: Blob): Promise<Uint8Array> {
  if (typeof file.arrayBuffer === 'function')
    return new Uint8Array(await file.arrayBuffer());
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer));
    reader.onerror = () => reject(reader.error);
    reader.readAsArrayBuffer(file);
  });
}
