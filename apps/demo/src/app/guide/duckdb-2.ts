import type { DuckDBBundles } from '@duckdb/duckdb-wasm';

const CDN = 'https://cdn.jsdelivr.net/npm';
const FILES = `${CDN}/@duckdb/duckdb-wasm@1.33.1-dev136.0/dist`;

/**
 * Only this site needs it, as its other pages run DuckDB 1. In an
 * app, install DuckDB 2 and leave `bundles` out.
 */
export const DUCKDB_2: DuckDBBundles = {
  mvp: {
    mainModule: `${FILES}/duckdb-base.wasm`,
    mainWorker: `${FILES}/duckdb-browser-base.worker.js`,
  },
};
