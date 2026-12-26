import type { SqlParam, SqlQueryInit } from 'ngx-duckkit';
import type { DuckDBRequestMatch, DuckDBTestRequest } from './types';

/** `SELECT * FROM orders WHERE region = ? ['EMEA']`, for messages and to compare two queries. */
export function describeQuery({ text, params }: SqlQueryInit): string {
  const values = params.map(describeValue).join(', ');
  return params.length > 0 ? `${oneLine(text)} [${values}]` : oneLine(text);
}

export function describeMatch(match: DuckDBRequestMatch): string {
  if (typeof match === 'string') return `"${oneLine(match)}"`;
  if (typeof match === 'function' || match instanceof RegExp)
    return oneLine(String(match));
  return describeQuery(match);
}

export function matches(
  request: DuckDBTestRequest,
  match: DuckDBRequestMatch,
): boolean {
  if (typeof match === 'function') return match(request);
  const text = oneLine(request.query.text);
  if (typeof match === 'string') return text.includes(oneLine(match));
  // Unlike `test()`, it starts from the beginning each time, also with a `g`.
  if (match instanceof RegExp) return text.search(match) >= 0;
  return describeQuery(request.query) === describeQuery(match);
}

function oneLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

/** Shows `1`, `'1'` and `1n` as what they are. */
function describeValue(value: SqlParam): string {
  if (typeof value === 'string') return `'${value.replaceAll("'", "''")}'`;
  if (typeof value === 'bigint') return `${value}n`;
  // Not `toISOString()`, which throws for an invalid date.
  if (value instanceof Date) return value.toJSON() ?? String(value);
  if (value instanceof Uint8Array) return `Uint8Array(${value.join(', ')})`;
  return String(value);
}
