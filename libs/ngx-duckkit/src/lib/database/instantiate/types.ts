import type {
  AsyncDuckDB,
  AsyncDuckDBConnection,
  DuckDBBundles,
  DuckDBConfig,
  Logger,
} from '@duckdb/duckdb-wasm';
import { DownloadProgress } from '../../core/progress/types';
import type { DatabaseTabs } from '../tabs/tabs';

/** Options for {@link instantiateDuckDB}. */
export interface InstantiateDuckDBOptions {
  /**
   * Where to load the DuckDB-WASM worker and `.wasm` files from. Defaults to jsDelivr, at the
   * version of `@duckdb/duckdb-wasm` the app was built with. Use {@link selfHostedBundles} to
   * serve them yourself.
   */
  readonly bundles?: DuckDBBundles | undefined;
  /**
   * The folder that DuckDB downloads its extensions from, such as its readers for Parquet and
   * JSON. Defaults to `https://extensions.duckdb.org`. To serve them yourself, put them in your
   * app with `ng generate ngx-duckkit:extensions`, and give `'duckdb/extensions/'`.
   */
  readonly extensions?: string | undefined;
  /** Passed to `AsyncDuckDB.open()`. */
  readonly config?: DuckDBConfig | undefined;
  /** Where to keep the database: `opfs('app.db')` keeps it after a reload. In memory by default. */
  readonly storage?: DuckDBStorage | undefined;
  /** DuckDB-WASM logger. Defaults to a logger that discards everything. */
  readonly logger?: Logger | undefined;
}

/** A place for the database: see `opfs()`. */
export interface DuckDBStorage {
  /** @internal Opens the database there, on a worker that has just started. */
  open(db: AsyncDuckDB, config: DuckDBConfig): Promise<void>;
  /** @internal There when the tabs of the app share the database, so that one opens it for all. */
  readonly tabs?: DatabaseTabs | undefined;
}

/** The started database and the connection every query runs on, as {@link DuckDBOptions.init} receives them. */
export interface DuckDBInitContext {
  readonly db: AsyncDuckDB;
  /** The connection every query runs on, so temporary tables and `SET` settings made here stay. */
  readonly connection: AsyncDuckDBConnection;
}

/**
 * Hears how far the download of DuckDB's `.wasm` file is, and `undefined` once it is over. Answers
 * whether anyone looks at it: only for them is it worth a request to find out the total.
 */
export type DownloadListener = (
  progress: DownloadProgress | undefined,
) => boolean;
