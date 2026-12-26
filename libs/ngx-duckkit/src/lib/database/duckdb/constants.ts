import { InjectionToken } from '@angular/core';
import { DuckDBOptions } from './types';

/** The options given to {@link provideDuckDB}. */
export const DUCKDB_OPTIONS = new InjectionToken<DuckDBOptions>(
  'DUCKDB_OPTIONS',
);

/** The start of a read-only query, once comments and strings are masked. */
export const READ =
  /^(?:select|from|with|values|table|describe|desc|show|summarize|pivot|unpivot)\b/i;

/** Line comments, strings, quoted names, dollar quotes, and block-comment starts. */
export const OPAQUE =
  /--[^\n\r]*|\/\*|\be'(?:[^'\\]|''|\\[\s\S])*(?:'|$)|'(?:[^']|'')*(?:'|$)|"(?:[^"]|"")*(?:"|$)|(?<![\w$])\$(\w*)\$[\s\S]*?(?:\$\1\$|$)/gi;

/** Masked text that holds more than one statement. */
export const SEVERAL = /;\s*\S/;
