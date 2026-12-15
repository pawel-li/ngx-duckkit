import { InjectionToken } from '@angular/core';
import { DuckDBOptions } from './types';

/** The options given to {@link provideDuckDB}. */
export const DUCKDB_OPTIONS = new InjectionToken<DuckDBOptions>(
  'DUCKDB_OPTIONS',
);
