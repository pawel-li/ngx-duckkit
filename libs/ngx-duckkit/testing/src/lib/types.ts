import type { ArrowTable, DuckDBOptions } from 'ngx-duckkit';

/** Options for {@link provideDuckDBTesting}: those of `provideDuckDB()` that do not concern the browser. */
export type DuckDBTestingOptions = Pick<
  DuckDBOptions,
  'tables' | 'init' | 'bigint'
>;

/** What DuckDB-WASM's `AsyncDuckDB` and its connections do through a worker, done at once. */
export interface BlockingStatement {
  query(...params: unknown[]): ArrowTable;
  send(...params: unknown[]): unknown;
  close(): void;
}

export interface BlockingConnection {
  query(text: string): ArrowTable;
  send(text: string, allowStreamResult?: boolean): Promise<unknown>;
  cancelSent(): boolean;
  getTableNames(text: string): string[];
  prepare(text: string): BlockingStatement;
  insertArrowFromIPCStream(buffer: Uint8Array, options: unknown): void;
  insertCSVFromPath(path: string, options: unknown): void;
  insertJSONFromPath(path: string, options: unknown): void;
  close(): void;
}

export interface BlockingDuckDB {
  instantiate(): Promise<unknown>;
  /** Replaces the database with a new, empty one. Its connections must not be used after that. */
  reset(): void;
  connect(): BlockingConnection;
  fetchQueryResults(connection: number): Uint8Array | null;
  registerFileText(name: string, text: string): void;
  registerFileBuffer(name: string, buffer: Uint8Array): void;
  dropFile(name: string): void;
  dropFiles(names?: string[]): void;
  flushFiles(): void;
  copyFileToBuffer(name: string): Uint8Array;
  globFiles(path: string): unknown[];
  tokenize(text: string): unknown;
  getVersion(): string;
  getFeatureFlags(): number;
}

/** The part of `@duckdb/duckdb-wasm/dist/duckdb-node-blocking.cjs` used here. */
export interface DuckDBNodeModule {
  createDuckDB(
    bundles: unknown,
    logger: unknown,
    runtime: unknown,
  ): Promise<BlockingDuckDB>;
  VoidLogger: new () => unknown;
  NODE_RUNTIME: unknown;
}

export interface NodeRequire {
  (id: string): unknown;
  resolve(id: string): string;
}

/** The part of Node used here. The library is compiled without Node's types. */
export interface NodeBuiltins {
  module: { createRequire(from: string): NodeRequire };
  path: {
    dirname(path: string): string;
    join(...paths: string[]): string;
  };
  fs: {
    existsSync(path: string): boolean;
    mkdirSync(path: string, options: { recursive: boolean }): unknown;
    readdirSync(path: string): string[];
    readFileSync(path: string): Uint8Array<ArrayBuffer>;
    renameSync(from: string, to: string): void;
    writeFileSync(path: string, data: Uint8Array): void;
  };
  os: { homedir(): string };
  child_process: {
    spawnSync(
      command: string,
      args: string[],
      options: {
        env: Record<string, string | undefined>;
        maxBuffer: number;
        timeout: number;
      },
    ): {
      status: number | null;
      stdout: Uint8Array<ArrayBuffer>;
      stderr: Uint8Array;
      error?: Error;
    };
  };
}

export interface NodeProcess {
  getBuiltinModule?<K extends keyof NodeBuiltins>(id: K): NodeBuiltins[K];
  cwd(): string;
  readonly pid: number;
  readonly execPath: string;
  readonly env: Record<string, string | undefined>;
}
