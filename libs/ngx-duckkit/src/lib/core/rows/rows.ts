import { ARROW_TIME_UNIT, ARROW_TYPE_ID } from './constants';
import { ArrowField, ArrowTable, ArrowType, BigIntMode, SqlRow } from './types';

/**
 * Converts an Apache Arrow table into plain objects, one per row.
 *
 * Arrow's own row objects hold `DECIMAL` values unscaled (12.34 reads as 1234), give nested
 * lists and structs as Arrow vectors and rows, and give 64-bit integers as `bigint`. This turns
 * all of them into plain JavaScript: decimals become numbers, lists become arrays, structs and
 * maps become objects, and 64-bit integers follow `bigint`. `DATE` and `TIMESTAMP` stay as
 * milliseconds since the epoch, which `DatePipe` and `new Date()` accept, and `TIME` becomes
 * milliseconds since midnight. `BLOB` stays a `Uint8Array`.
 *
 * Throws for an `INTERVAL` value, which Apache Arrow's JavaScript reader decodes wrongly, and
 * for two columns with the same name, as `SELECT *` over a join often gives: a row object holds
 * one value per name, so the others would be lost.
 */
export function tableToRows(
  table: ArrowTable,
  bigint: BigIntMode = 'number',
): SqlRow[] {
  const fields = table.schema.fields;
  assertUniqueNames(fields);
  const columns = fields.map((_, i) => table.getChildAt(i));
  const rows: SqlRow[] = new Array(table.numRows);

  for (let r = 0; r < table.numRows; r++) {
    const row: SqlRow = {};
    for (let c = 0; c < fields.length; c++) {
      const value = convert(columns[c]?.get(r), fields[c].type, bigint);
      setOwn(row, fields[c].name, value);
    }
    rows[r] = row;
  }
  return rows;
}

/**
 * Throws when columns share a name, whether or not there are rows, so a query does not start
 * failing only once data arrives. Names that differ in case are different keys, and pass.
 */
function assertUniqueNames(fields: readonly ArrowField[]): void {
  const seen = new Set<string>();
  const repeated = new Set<string>();
  for (const { name } of fields) (seen.has(name) ? repeated : seen).add(name);
  if (repeated.size === 0) return;

  const names = [...repeated].map((name) => `"${name}"`).join(', ');
  throw new Error(
    `[ngx-duckkit] More than one column is named ${names}: a row holds one value per name, so the others would be lost. Give each column its own name with AS, for example SELECT a.*, b.name AS b_name, or leave the extra ones out, with JOIN … USING (…) for join keys or SELECT * EXCLUDE (b.name).`,
  );
}

function convert(value: unknown, type: ArrowType, bigint: BigIntMode): unknown {
  if (value === null || value === undefined) return null;

  switch (type.typeId) {
    case ARROW_TYPE_ID.DECIMAL:
      return decimal(String(value), type.scale ?? 0, bigint);
    case ARROW_TYPE_ID.TIME:
      return time(value, type.unit);
    case ARROW_TYPE_ID.INTERVAL:
      throw new Error(
        '[ngx-duckkit] INTERVAL values cannot be read: Apache Arrow for JavaScript decodes them wrongly. Convert them in SQL, for example with epoch(…) for seconds or CAST(… AS VARCHAR).',
      );
    case ARROW_TYPE_ID.LIST:
    case ARROW_TYPE_ID.FIXED_SIZE_LIST: {
      const item = type.children?.[0]?.type;
      const items = Array.from(value as Iterable<unknown>);
      return item ? items.map((v) => convert(v, item, bigint)) : items;
    }
    case ARROW_TYPE_ID.STRUCT: {
      const fields = type.children ?? [];
      return toObject(value, (i) => fields[i]?.type, bigint);
    }
    case ARROW_TYPE_ID.MAP: {
      // A map is a list of `entries: Struct<key, value>`.
      const valueType = type.children?.[0]?.type.children?.[1]?.type;
      return toObject(value, () => valueType, bigint);
    }
    default:
      return typeof value === 'bigint' && bigint === 'number'
        ? Number(value)
        : value;
  }
}

/** A time of day as milliseconds since midnight, like `DATE` and `TIMESTAMP` values. */
function time(value: unknown, unit: number | undefined): number {
  const n = typeof value === 'bigint' ? Number(value) : (value as number);
  switch (unit) {
    case ARROW_TIME_UNIT.SECOND:
      return n * 1000;
    case ARROW_TIME_UNIT.MICROSECOND:
      return n / 1000;
    case ARROW_TIME_UNIT.NANOSECOND:
      return n / 1_000_000;
    default:
      return n;
  }
}

/**
 * Arrow stores a decimal as its unscaled integer; `String()` of it gives those digits. Placing
 * the decimal point in the string (rather than dividing) keeps the nearest double exact.
 */
function decimal(
  unscaled: string,
  scale: number,
  mode: BigIntMode,
): number | bigint {
  if (scale === 0)
    return mode === 'bigint' ? BigInt(unscaled) : Number(unscaled);

  const negative = unscaled.startsWith('-');
  const digits = (negative ? unscaled.slice(1) : unscaled).padStart(
    scale + 1,
    '0',
  );
  const text = `${digits.slice(0, -scale)}.${digits.slice(-scale)}`;
  return Number(negative ? `-${text}` : text);
}

/**
 * An Arrow struct or map row as a plain object, its values converted with the type `typeOf`
 * gives for their position. Both rows iterate as `[key, value]` pairs; their `toJSON()` is not
 * used, as it drops a `__proto__` key.
 */
function toObject(
  row: unknown,
  typeOf: (index: number) => ArrowType | undefined,
  bigint: BigIntMode,
): SqlRow {
  return Object.fromEntries(
    Array.from(row as Iterable<[PropertyKey, unknown]>, ([key, item], i) => {
      const type = typeOf(i);
      return [key, type ? convert(item, type, bigint) : item];
    }),
  );
}

/** Sets `row[key]` as its own property: `=` would set the prototype for a `__proto__` key. */
function setOwn(row: SqlRow, key: string, value: unknown): void {
  if (key === '__proto__') {
    Object.defineProperty(row, key, {
      value,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  } else {
    row[key] = value;
  }
}
