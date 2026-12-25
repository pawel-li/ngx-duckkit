import { sql, sqlString, toSqlQuery } from './sql';
import { PlainValue, SqlParam, SqlQuery } from './types';

/**
 * A value as text in SQL, for the places where DuckDB takes no parameter: `CREATE VIEW` and
 * `CREATE MACRO`, a `DEFAULT`, `COMMENT ON`, `ATTACH`, the source of a `PIVOT`, or a script of
 * several statements. A list becomes one in brackets, as in the {@link sql} tag. Text is quoted,
 * so that it can only ever be text.
 *
 * Anywhere else, put the value into the tag itself.
 *
 * @example
 * ```ts
 * sql`CREATE VIEW recent AS SELECT * FROM orders WHERE day >= ${sqlLiteral(day)}`
 * ```
 */
export function sqlLiteral(value: SqlParam | readonly SqlParam[]): SqlQuery {
  const { text, params } = sql`${value}`;
  let i = 0;
  return toSqlQuery(
    text.replaceAll('?', () => literalOf(plainValue(params[i++]))),
  );
}

/** A value as both SQL and JSON have it. Where they have no form for it, it is text, which DuckDB casts. */
export function plainValue(value: SqlParam): PlainValue {
  switch (typeof value) {
    case 'undefined':
      return null;
    case 'string':
      // Half an emoji, as `slice()` may leave, has no UTF-8. In JSON it makes DuckDB-WASM fail.
      return value.replace(/[\ud800-\udfff]/gu, '\ufffd');
    case 'number':
      if (Number.isNaN(value)) return null;
      // JSON would make it NULL, which no row matches.
      return Number.isFinite(value) ? value : String(value);
    case 'bigint':
      // DuckDB would read one beyond HUGEINT as a DOUBLE.
      return BigInt.asIntN(128, value) === value ? value : String(value);
    case 'object':
      return value === null || value instanceof Uint8Array
        ? value
        : plainValue(value.toJSON());
    default:
      return value;
  }
}

/** A value as DuckDB reads it from SQL. A text that matches `lost` cannot be in quotes. */
export function literalOf(value: PlainValue, lost = /\0/): string {
  switch (typeof value) {
    case 'string':
      return lost.test(value)
        ? `decode(${bytesLiteral(new TextEncoder().encode(value))})`
        : sqlString(value);
    case 'number':
    case 'bigint':
      return numberLiteral(value);
    case 'object':
      return value ? bytesLiteral(value) : 'NULL';
    default:
      return String(value);
  }
}

function numberLiteral(value: number | bigint): string {
  // With an exponent it is a DOUBLE. DuckDB reads `0.5` as DECIMAL, which counts differently.
  const digits =
    typeof value === 'bigint' || Number.isSafeInteger(value)
      ? String(value)
      : value.toExponential();
  // In brackets, as `-` before a `-` starts a comment.
  return value < 0 ? `(${digits})` : digits;
}

function bytesLiteral(bytes: Uint8Array): string {
  let binary = '';
  // In parts, as each byte is an argument of the call.
  for (let i = 0; i < bytes.length; i += 10_000)
    binary += String.fromCharCode(...bytes.subarray(i, i + 10_000));
  return `from_base64('${btoa(binary)}')`;
}
