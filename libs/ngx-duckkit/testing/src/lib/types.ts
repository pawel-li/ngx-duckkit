import type {
  ArrowTable,
  DuckDBOptions,
  RefreshOptions,
  SqlQuery,
  SqlQueryError,
  SqlQueryInit,
} from 'ngx-duckkit';

/**
 * Options for {@link provideDuckDBTesting}. `tables`, `init`, `bigint`, `log` and a local folder
 * path in `extensions` are used. Browser-only options (`bundles`, `storage`, `config`, `logger`,
 * `instantiate`) are accepted so apps can share one config object, and ignored.
 */
export type DuckDBTestingOptions = DuckDBOptions;

/**
 * Says which queries a test means. White space does not count, neither in a string nor in a query.
 *
 * - a string: a part of the SQL
 * - a regular expression: for the SQL, all of it on one line
 * - a query from the `sql` tag: the same SQL with the same values
 * - a function: what it returns `true` for
 */
export type DuckDBRequestMatch =
  | string
  | RegExp
  | SqlQueryInit
  | ((request: DuckDBTestRequest) => boolean);

/**
 * A query that waits for the test to answer it, with `flush()` or `error()`: one of a
 * `sqlResource()`, of `DuckDB.query()`, of `DuckDB.exec()` or of `DuckDB.toFile()`.
 */
export interface DuckDBTestRequest {
  /** The query, with its values in `query.params`. */
  readonly query: SqlQuery;
  /** The name of the file, for `toFile()`. */
  readonly file: string | undefined;
  /** The tables that the query says it writes to. */
  readonly changes: readonly (string | readonly [string, ...string[]])[];
  /** Whether nobody waits for the answer any more, as when a newer query of the resource replaced it. */
  readonly cancelled: boolean;
  /**
   * Answers with rows, or with the contents of the file for `toFile()`. The rows are given as they
   * are: nothing checks that the SQL would give them. Leave them out for `exec()`, which gives
   * none, and for a query that finds nothing.
   */
  flush(answer?: readonly object[] | BlobPart): void;
  /**
   * Answers with an error. Text is what DuckDB says, such as `'Catalog Error: Table with name …'`,
   * and gives a `SqlQueryError`. So does an object, for the fields that text does not have. An
   * `Error` is given as it is. One that says that DuckDB did not start, or that its worker failed,
   * does what `failStart()` and `failWorker()` do.
   */
  error(reason: string | DuckDBQueryErrorInit | Error): void;
}

/** What DuckDB says of a query that it rejects, for the fields of the `SqlQueryError`. */
export interface DuckDBQueryErrorInit
  extends Partial<
    Pick<SqlQueryError, 'subtype' | 'identifier' | 'candidates'>
  > {
  /** As `Binder`. The message of the error starts with it. */
  readonly kind: string;
  /** Without the kind, and without the line of SQL that DuckDB points at. */
  readonly message: string;
  /**
   * Where the error is in `query.text`, from 0. After hard spaces, as text from a web page may
   * have, the error gives a place that is too far.
   */
  readonly position?: SqlQueryError['position'] | undefined;
}

/** A call to `DuckDB.refresh()` that waits for the test to answer it. */
export interface DuckDBTestRefresh {
  readonly table: string;
  readonly options: RefreshOptions;
  /** Whether the injector was destroyed before there was an answer. */
  readonly cancelled: boolean;
  /** The table has new rows. Each `sqlResource()` that names it with `table()` runs its query again. */
  flush(): void;
  /** The table did not refresh: `reason` is the cause of the `refresh-failed` error. */
  error(reason: string | Error): void;
}

/** What a call needs of the stub that it waits in. */
export interface StubHost {
  /** There is an answer, so DuckDB has started. What shows the tables that `changed` follows. */
  answered(changed: readonly (string | readonly [string, ...string[]])[]): void;
  failStart(reason: Error): void;
  failWorker(reason: Error): void;
}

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
    resolve(...paths: string[]): string;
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
      error?: Error | undefined;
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
