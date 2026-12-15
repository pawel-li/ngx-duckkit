import type { DuckDBBundles, DuckDBConfig, Logger } from '@duckdb/duckdb-wasm';
import { DUCKKIT_ERROR_CODE } from '../../core/errors/constants';

/** Options for {@link instantiateDuckDB}. */
export interface InstantiateDuckDBOptions {
  /**
   * Where to load the DuckDB-WASM worker and `.wasm` files from. Defaults to jsDelivr, at the
   * version of `@duckdb/duckdb-wasm` the app was built with. Use {@link selfHostedBundles} to
   * serve them yourself.
   */
  readonly bundles?: DuckDBBundles;
  /** Passed to `AsyncDuckDB.open()`, for example to attach an OPFS file with `path`. */
  readonly config?: DuckDBConfig;
  /** DuckDB-WASM logger. Defaults to a logger that discards everything. */
  readonly logger?: Logger;
}

/** The codes of a `DuckDBStartError`. */
export type DuckDBStartErrorCode =
  | typeof DUCKKIT_ERROR_CODE.NOT_IN_BROWSER
  | typeof DUCKKIT_ERROR_CODE.BAD_BUNDLE
  | typeof DUCKKIT_ERROR_CODE.START_FAILED;
