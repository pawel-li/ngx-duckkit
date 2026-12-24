import { InjectionToken } from '@angular/core';
import { DuckDBOptions } from './types';

/** The options given to {@link provideDuckDB}. */
export const DUCKDB_OPTIONS = new InjectionToken<DuckDBOptions>(
  'DUCKDB_OPTIONS',
);

/**
 * The start of a query that reads, after any spaces and comments. A block comment goes to its first
 * end and no further: with more than one way to read them, many comments would take for ever.
 */
export const READ =
  /^(?:\s|--[^\n]*\n|\/\*(?:[^*]|\*(?!\/))*\*\/)*\(*\s*(?:select|from|with|values|table|pivot|unpivot)\b/i;

/** What a query has somewhere that changes rows, as it may after `WITH`. */
export const CHANGE = /\b(?:insert|update|delete|merge)\b/i;

/** Text that may hold more than one statement. One with a semicolon in a string also matches. */
export const SEVERAL = /;\s*\S/;
