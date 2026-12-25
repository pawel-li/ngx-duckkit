import { DUCKKIT_ERROR_CODE } from '../errors/constants';
import { messageOf } from '../errors/errors';
import { cellReader, setOwn } from './cells';
import {
  ARROW_PLAIN_TYPE_ID,
  ARROW_TIME_UNIT,
  ARROW_TYPE_ID,
  INFINITE_NANOSECONDS,
} from './constants';
import { SqlResultError } from './errors';
import {
  ArrowField,
  ArrowTable,
  ArrowType,
  ArrowVector,
  BigIntMode,
  SqlColumn,
  SqlColumnType,
  SqlRow,
} from './types';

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
 * Arrow does not tell a `TIMETZ` from a `TIME`, or a `UHUGEINT` from a `HUGEINT`: the offset of the
 * first is lost, and the second reads as negative from 2^127 on. Cast these to `VARCHAR` in SQL.
 *
 * Throws a {@link SqlResultError} for two columns with the same name (`duplicate-columns`), as
 * `SELECT *` over a join often gives: a row object holds one value per name, so the others
 * would be lost. Also for values that cannot be read (`unsupported-type`): an `INTERVAL`, which
 * Apache Arrow's JavaScript reader decodes wrongly; a `UNION` with a member that needs
 * converting, as Arrow does not say which member a value is; a `STRUCT` with unnamed fields; a
 * date or timestamp out of range, such as `'infinity'`; a list or struct as a `MAP` key with a
 * `DECIMAL`, `TIME` or `INTERVAL` inside; and, in `'number'` mode, an integer too large for a
 * number to hold exactly.
 */
export function tableToRows(
  table: ArrowTable,
  bigint: BigIntMode = 'number',
): SqlRow[] {
  const { numRows, schema } = table;
  assertUniqueNames(schema.fields);
  // Column by column, as the values of one are all read in the same way.
  const columns = schema.fields.map((field, c) => ({
    name: field.name,
    values: readColumn(table.getChildAt(c), numRows, field, bigint),
  }));

  const rows: SqlRow[] = new Array(numRows);
  for (let r = 0; r < numRows; r++) {
    const row: SqlRow = {};
    for (const { name, values } of columns) setOwn(row, name, values[r]);
    rows[r] = row;
  }
  return rows;
}

/**
 * The columns of an Apache Arrow table, also when it has no rows. The types say what
 * {@link tableToRows} makes of the values, so pass the same `bigint` to both.
 */
export function tableToColumns(
  table: Pick<ArrowTable, 'schema'>,
  bigint: BigIntMode = 'number',
): SqlColumn[] {
  return table.schema.fields.map(({ name, type }) => ({
    name,
    type: columnType(type, bigint),
  }));
}

/** What {@link convert} returns for the values of a type. */
function columnType(type: ArrowType, bigint: BigIntMode): SqlColumnType {
  switch (type.typeId) {
    case ARROW_PLAIN_TYPE_ID.INT:
      return type.bitWidth === 64 ? bigint : 'number';
    case ARROW_PLAIN_TYPE_ID.FLOAT:
      return 'number';
    case ARROW_TYPE_ID.DECIMAL:
      // A HUGEINT arrives as a decimal without a scale.
      return type.scale ? 'number' : bigint;
    case ARROW_PLAIN_TYPE_ID.UTF8:
    case ARROW_PLAIN_TYPE_ID.DICTIONARY:
      return 'string';
    case ARROW_PLAIN_TYPE_ID.BOOL:
      return 'boolean';
    case ARROW_PLAIN_TYPE_ID.BINARY:
      return 'blob';
    case ARROW_TYPE_ID.DATE:
      return 'date';
    case ARROW_TYPE_ID.TIMESTAMP:
      return type.timezone ? 'timestamptz' : 'timestamp';
    case ARROW_TYPE_ID.TIME:
      return 'time';
    case ARROW_TYPE_ID.LIST:
    case ARROW_TYPE_ID.FIXED_SIZE_LIST:
      return 'list';
    case ARROW_TYPE_ID.STRUCT:
      return 'struct';
    case ARROW_TYPE_ID.MAP:
      return 'map';
    default:
      return 'other';
  }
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
  throw new SqlResultError(
    DUCKKIT_ERROR_CODE.DUPLICATE_COLUMNS,
    [...repeated],
    `[ngx-duckkit] More than one column is named ${names}: a row holds one value per name, so the others would be lost. Give each column its own name with AS, for example SELECT a.*, b.name AS b_name, or leave the extra ones out, with JOIN … USING (…) for join keys or SELECT * EXCLUDE (b.name).`,
  );
}

/** The values of a column: right from Arrow's buffers where that is sure to be right, or one by one. */
function readColumn(
  vector: ArrowVector | null,
  numRows: number,
  { name, type }: ArrowField,
  bigint: BigIntMode,
): unknown[] {
  const values: unknown[] = new Array(numRows);
  let r = 0;
  for (const part of vector?.data ?? []) {
    const readCell = cellReader(part, type, bigint);
    for (let i = 0; i < part.length; i++, r++) values[r] = readCell?.(i);
  }
  for (r = 0; r < numRows; r++)
    if (values[r] === undefined)
      values[r] = read(vector, r, type, bigint, name);
  return values;
}

/** One cell of the result, converted. What Arrow throws for a value becomes a {@link SqlResultError}. */
function read(
  vector: ArrowVector | null,
  index: number,
  type: ArrowType,
  bigint: BigIntMode,
  column: string,
): unknown {
  try {
    return convert(vector?.get(index), type, bigint, column);
  } catch (cause) {
    if (cause instanceof SqlResultError) throw cause;
    throw new SqlResultError(
      DUCKKIT_ERROR_CODE.UNSUPPORTED_TYPE,
      [column],
      `[ngx-duckkit] Column "${column}" holds a value that cannot be read: ${messageOf(cause)} Convert it in SQL, for example with CAST(… AS VARCHAR).`,
      { cause },
    );
  }
}

/** A value as plain JavaScript. `column` is the name of the result column it came from, for errors. */
function convert(
  value: unknown,
  type: ArrowType,
  bigint: BigIntMode,
  column: string,
): unknown {
  if (value === null || value === undefined) return null;

  switch (type.typeId) {
    case ARROW_TYPE_ID.DECIMAL:
      return type.scale
        ? decimal(String(value), type.scale)
        : integer(BigInt(String(value)), bigint, column);
    case ARROW_TYPE_ID.DATE:
    case ARROW_TYPE_ID.TIMESTAMP:
      // Caught by read(), which names the column. A Date cannot hold it either.
      if (
        Number.isNaN(new Date(value as number).getTime()) ||
        (type.unit === ARROW_TIME_UNIT.NANOSECOND &&
          Math.abs(value as number) >= INFINITE_NANOSECONDS)
      )
        throw new RangeError('it is outside the range of a JavaScript date.');
      return value;
    case ARROW_TYPE_ID.TIME:
      return time(value, type.unit);
    case ARROW_TYPE_ID.INTERVAL:
      throw new SqlResultError(
        DUCKKIT_ERROR_CODE.UNSUPPORTED_TYPE,
        [column],
        `[ngx-duckkit] Column "${column}" holds INTERVAL values, which cannot be read: Apache Arrow for JavaScript decodes them wrongly. Convert them in SQL, for example with epoch(…) for seconds or CAST(… AS VARCHAR).`,
      );
    case ARROW_TYPE_ID.LIST:
    case ARROW_TYPE_ID.FIXED_SIZE_LIST: {
      const item = type.children?.[0]?.type;
      const items = Array.from(value as Iterable<unknown>);
      return item ? items.map((v) => convert(v, item, bigint, column)) : items;
    }
    case ARROW_TYPE_ID.STRUCT: {
      const fields = type.children ?? [];
      const struct = toObject(value, (i) => fields[i]?.type, bigint, column);
      if (Object.keys(struct).length < fields.length)
        throw new SqlResultError(
          DUCKKIT_ERROR_CODE.UNSUPPORTED_TYPE,
          [column],
          `[ngx-duckkit] Column "${column}" holds a struct with unnamed fields, as (a, b) or row(a, b) gives: an object holds one value per name, so the others would be lost. Name them in SQL, with {'a': a, 'b': b} or struct_pack(a := a, b := b).`,
        );
      return struct;
    }
    case ARROW_TYPE_ID.MAP: {
      // A map is a list of `entries: Struct<key, value>`.
      const [key, item] = type.children?.[0]?.type.children ?? [];
      // A list or struct as a key is written as Arrow writes it, without converting.
      if (key?.type.children?.some((field) => isWrongUnconverted(field.type)))
        throw new SqlResultError(
          DUCKKIT_ERROR_CODE.UNSUPPORTED_TYPE,
          [column],
          `[ngx-duckkit] Column "${column}" holds a MAP whose keys have a DECIMAL, TIME or INTERVAL inside, which cannot be read: they would arrive as other values. Make the key text in SQL, or use CAST(… AS VARCHAR) on the column.`,
        );
      return toObject(value, () => item?.type, bigint, column, key?.type);
    }
    case ARROW_TYPE_ID.UNION:
      if (type.children?.some((member) => isConverted(member.type)))
        throw new SqlResultError(
          DUCKKIT_ERROR_CODE.UNSUPPORTED_TYPE,
          [column],
          `[ngx-duckkit] Column "${column}" holds UNION values with a DECIMAL, TIME, INTERVAL or nested member, which cannot be read: Apache Arrow for JavaScript does not say which member a value is. Take a member out in SQL, for example with union_extract(…), or use CAST(… AS VARCHAR).`,
        );
      // A number is a date or timestamp when no member is a number, so it must be one in range.
      if (typeof value === 'number' && !type.children?.some(isNumber))
        for (const member of type.children ?? [])
          if (isTemporal(member.type))
            convert(value, member.type, bigint, column);
      return typeof value === 'bigint' ? integer(value, bigint, column) : value;
    default:
      return typeof value === 'bigint' ? integer(value, bigint, column) : value;
  }
}

/** A 64-bit or larger integer, which must be exact: a rounded id would match other rows. */
function integer(
  value: bigint,
  mode: BigIntMode,
  column: string,
): number | bigint {
  if (mode === 'bigint') return value;
  const n = Number(value);
  if (Number.isSafeInteger(n)) return n;
  throw new SqlResultError(
    DUCKKIT_ERROR_CODE.UNSUPPORTED_TYPE,
    [column],
    `[ngx-duckkit] Column "${column}" holds ${value}, beyond the integers a JavaScript number holds exactly (2^53 - 1). Use CAST(… AS VARCHAR) in SQL, or CAST(… AS DOUBLE) if a rounded value will do, or set bigint: 'bigint' in provideDuckDB().`,
  );
}

/** Whether {@link convert} needs to know that a value is of this type to read it right. */
function isConverted(type: ArrowType): boolean {
  return (
    type.typeId !== ARROW_TYPE_ID.DATE &&
    type.typeId !== ARROW_TYPE_ID.TIMESTAMP &&
    (Object.values(ARROW_TYPE_ID) as number[]).includes(type.typeId)
  );
}

function isTemporal({ typeId }: ArrowType): boolean {
  return typeId === ARROW_TYPE_ID.DATE || typeId === ARROW_TYPE_ID.TIMESTAMP;
}

function isNumber({ type }: ArrowField): boolean {
  return (
    type.typeId === ARROW_PLAIN_TYPE_ID.INT ||
    type.typeId === ARROW_PLAIN_TYPE_ID.FLOAT
  );
}

/** Whether Arrow gives a value of this type, or one inside it, as another one than it is. */
function isWrongUnconverted({ typeId, scale, children }: ArrowType): boolean {
  return (
    typeId === ARROW_TYPE_ID.TIME ||
    typeId === ARROW_TYPE_ID.INTERVAL ||
    (typeId === ARROW_TYPE_ID.DECIMAL && !!scale) ||
    !!children?.some((child) => isWrongUnconverted(child.type))
  );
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
function decimal(unscaled: string, scale: number): number {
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
 * used, as it drops a `__proto__` key. The keys of a map have a type too, `keyType`: decimals,
 * times, dates, timestamps and intervals are read like values, and 64-bit integers are always exact.
 */
function toObject(
  row: unknown,
  typeOf: (index: number) => ArrowType | undefined,
  bigint: BigIntMode,
  column: string,
  keyType?: ArrowType,
): SqlRow {
  // Converted to check them, or to give what a value of the type gives.
  const scalar =
    !!keyType &&
    (isTemporal(keyType) ||
      keyType.typeId === ARROW_TYPE_ID.DECIMAL ||
      keyType.typeId === ARROW_TYPE_ID.TIME ||
      keyType.typeId === ARROW_TYPE_ID.INTERVAL);
  return Object.fromEntries(
    Array.from(row as Iterable<[PropertyKey, unknown]>, ([key, item], i) => {
      const type = typeOf(i);
      const name = scalar
        ? String(convert(key, keyType, 'bigint', column))
        : key;
      return [name, type ? convert(item, type, bigint, column) : item];
    }),
  );
}
