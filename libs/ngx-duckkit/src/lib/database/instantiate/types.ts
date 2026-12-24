import type {
  AsyncDuckDB,
  DuckDBBundles,
  DuckDBConfig,
  Logger,
} from '@duckdb/duckdb-wasm';
import { DUCKKIT_ERROR_CODE } from '../../core/errors/constants';
import type { DatabaseTabs } from '../tabs/tabs';

/** Options for {@link instantiateDuckDB}. */
export interface InstantiateDuckDBOptions {
  /**
   * Where to load the DuckDB-WASM worker and `.wasm` files from. Defaults to jsDelivr, at the
   * version of `@duckdb/duckdb-wasm` the app was built with. Use {@link selfHostedBundles} to
   * serve them yourself.
   */
  readonly bundles?: DuckDBBundles;
  /**
   * The folder that DuckDB downloads its extensions from, such as its readers for Parquet and
   * JSON. Defaults to `https://extensions.duckdb.org`. To serve them yourself, put them in your
   * app with `ng generate ngx-duckkit:extensions`, and give `'duckdb/extensions/'`.
   */
  readonly extensions?: string;
  /** Passed to `AsyncDuckDB.open()`. */
  readonly config?: DuckDBConfig;
  /** Where to keep the database: `opfs('app.db')` keeps it after a reload. In memory by default. */
  readonly storage?: DuckDBStorage;
  /** DuckDB-WASM logger. Defaults to a logger that discards everything. */
  readonly logger?: Logger;
}

/** A place for the database: see `opfs()`. */
export interface DuckDBStorage {
  /** @internal Opens the database there, on a worker that has just started. */
  open(db: AsyncDuckDB, config: DuckDBConfig): Promise<void>;
  /** @internal There when the tabs of the app share the database, so that one opens it for all. */
  readonly tabs?: DatabaseTabs;
}

/** The codes of a `DuckDBStartError`. */
export type DuckDBStartErrorCode =
  | typeof DUCKKIT_ERROR_CODE.NOT_IN_BROWSER
  | typeof DUCKKIT_ERROR_CODE.BAD_BUNDLE
  | typeof DUCKKIT_ERROR_CODE.START_FAILED
  | typeof DUCKKIT_ERROR_CODE.STORAGE_UNSUPPORTED
  | typeof DUCKKIT_ERROR_CODE.STORAGE_IN_USE;
