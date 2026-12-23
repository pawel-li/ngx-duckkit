import { InjectionToken } from '@angular/core';
import type { AsyncDuckDBConnection } from '@duckdb/duckdb-wasm';
import { DuckDBOptions } from './types';

/** The options given to {@link provideDuckDB}. */
export const DUCKDB_OPTIONS = new InjectionToken<DuckDBOptions>(
  'DUCKDB_OPTIONS',
);

/** What may come before the first word of a statement. */
const START = String.raw`^(?:\s|--[^\n]*\n|/\*[\s\S]*?\*/)*`;
/** The start of a `SET` or `RESET` that does not say for which connections. */
export const PLAIN_SET = new RegExp(
  `${START}(?:re)?set(?=\\s+(?!session\\b|local\\b|global\\b|variable\\b))`,
  'i',
);
/** Finds a `BEGIN` or `START TRANSACTION` anywhere, also after other statements. */
export const BEGIN = /\b(?:begin|start\s+transaction)\b/i;

/** Connections that ran a {@link BEGIN}, until a query finds that the transaction has ended. */
export const MAY_HAVE_BEGUN = new WeakSet<AsyncDuckDBConnection>();

/** The start of a statement that gives rows only with `RETURNING`. */
export const WRITE = new RegExp(
  `${START}(?:create|insert|update|delete|merge|copy)\\b`,
  'i',
);

/** The start of a statement that works as a subquery. */
export const READ = new RegExp(
  `${START}\\(*\\s*(?:select|from|with|values|table|pivot|unpivot)\\b`,
  'i',
);

/** The type of a column of an ENUM, and not of a list of them. */
export const ENUM = /^ENUM\(.*\)$/s;

/**
 * The spaces that DuckDB takes as plain ones, one character each, and the longer parts in which
 * it leaves them alone: strings, quoted names and line comments.
 */
export const HARD_SPACES =
  /'[^']*'|"[^"]*"|\$(\w*)\$[\s\S]*?\$\1\$|--[^\n]*|[\u00a0\u2000-\u200b\u202f\u205f\u2060\u3000\ufeff]/g;
