import {
  ARROW_DATE_UNIT,
  ARROW_HALF_PRECISION,
  ARROW_PLAIN_TYPE_ID,
  ARROW_TIME_UNIT,
  ARROW_TYPE_ID,
  DAY,
  MAX_DATE,
  SHORT_TEXT,
} from './constants';
import {
  ArrowData,
  ArrowField,
  ArrowType,
  BigIntMode,
  CellReader,
  SqlRow,
} from './types';

/**
 * How to read the values of one part of a column right from Arrow's buffers, for the types that
 * most results are made of. `Vector.get()` finds out the type again for each value, decodes each
 * text on its own and makes an object of each decimal, which was most of the time that a large
 * result took.
 *
 * It gives `undefined` for any other type, and its reader for a value that needs more care, such
 * as an integer that a number cannot hold. Those go through `Vector.get()`, which finds what is
 * wrong with them.
 */
export function cellReader(
  part: ArrowData,
  type: ArrowType,
  bigint: BigIntMode,
): CellReader | undefined {
  const read = valueReader(part, type, bigint);
  const { offset, nullCount, nullBitmap } = part;
  return read && nullCount > 0 && nullBitmap
    ? (i) => (bitAt(nullBitmap, offset + i) ? read(i) : null)
    : read;
}

/** Like {@link cellReader}, for values that are not `NULL`. */
function valueReader(
  part: ArrowData,
  { typeId, bitWidth, precision, scale, unit, children }: ArrowType,
  bigint: BigIntMode,
): CellReader | undefined {
  // The type says which of these the values are.
  const numbers = part.values as ArrayLike<number>;
  const integers = part.values as ArrayLike<bigint>;

  switch (typeId) {
    case ARROW_PLAIN_TYPE_ID.INT:
      if (bitWidth !== 64) return (i) => numbers[i];
      return bigint === 'bigint'
        ? (i) => integers[i]
        : (i) => exact(integers[i]);

    case ARROW_PLAIN_TYPE_ID.FLOAT:
      return precision === ARROW_HALF_PRECISION ? undefined : (i) => numbers[i];

    case ARROW_PLAIN_TYPE_ID.BOOL:
      return (i) => bitAt(numbers, part.offset + i);

    case ARROW_PLAIN_TYPE_ID.UTF8:
      return textReader(part);

    case ARROW_PLAIN_TYPE_ID.DICTIONARY: {
      const texts: unknown[] = [];
      return (i) => (texts[numbers[i]] ??= part.dictionary?.get(numbers[i]));
    }

    case ARROW_TYPE_ID.DECIMAL:
      // Without a scale it is an integer, as the sum of a BIGINT column is, and may be a bigint.
      return bitWidth === 128 && (scale || bigint === 'number')
        ? decimalReader(numbers, scale ?? 0)
        : undefined;

    case ARROW_TYPE_ID.DATE:
      return unit === ARROW_DATE_UNIT.DAY
        ? (i) => dateOf(numbers[i] * DAY)
        : undefined;

    case ARROW_TYPE_ID.TIMESTAMP:
      return unit === ARROW_TIME_UNIT.MICROSECOND
        ? (i) => {
            const micros = exact(integers[i]);
            if (micros === undefined) return undefined;
            const rest = micros % 1000;
            return dateOf((micros - rest) / 1000 + rest / 1000);
          }
        : undefined;

    case ARROW_TYPE_ID.LIST:
      return listReader(part, children?.[0]?.type, bigint);

    case ARROW_TYPE_ID.STRUCT:
      return structReader(part, children ?? [], bigint);

    default:
      return undefined;
  }
}

/** Whether the bit at an index is set, in one of Arrow's bitmaps. */
function bitAt(bitmap: ArrayLike<number>, index: number): boolean {
  return (bitmap[index >> 3] & (1 << (index & 7))) !== 0;
}

/**
 * Decodes the texts of a part together, as a call for each takes longer than the decoding. Where
 * each character is one byte, a text then starts at the same place as its bytes.
 */
function textReader({
  length,
  values,
  valueOffsets: offsets = [0],
}: ArrowData): CellReader {
  const decoder = new TextDecoder();
  const bytes = values as Uint8Array;
  const start = offsets[0];
  const size = offsets[length] - start;
  // A long text is worth a call, and a part of a string keeps all of it in memory.
  if (size <= length * SHORT_TEXT) {
    const texts = decoder.decode(bytes.subarray(start, start + size));
    if (texts.length === size)
      return (i) => texts.slice(offsets[i] - start, offsets[i + 1] - start);
  }
  return (i) => decoder.decode(bytes.subarray(offsets[i], offsets[i + 1]));
}

/**
 * A decimal is a whole number in four parts of 32 bits, the lowest first, which `10 ** scale`
 * divides. Both are exact for up to 2^53 and 10^22, so the result is the nearest number.
 */
function decimalReader(
  parts: ArrayLike<number>,
  scale: number,
): CellReader | undefined {
  if (scale > 22) return undefined;
  const divisor = Number(`1e${scale}`);
  return (i) => {
    const at = 4 * i;
    const high = parts[at + 1] | 0;
    // The upper half only repeats the sign, unless the number is larger than 64 bits.
    const sign = high >> 31;
    if ((parts[at + 2] | 0) !== sign || (parts[at + 3] | 0) !== sign)
      return undefined;
    const whole = high * 0x1_0000_0000 + parts[at];
    return Number.isSafeInteger(whole) ? whole / divisor : undefined;
  };
}

/** The items of all lists are one part, and the offsets say which of them are in a list. */
function listReader(
  { valueOffsets: offsets = [0], children }: ArrowData,
  type: ArrowType | undefined,
  bigint: BigIntMode,
): CellReader | undefined {
  const part = children?.[0];
  const read = part && type && cellReader(part, type, bigint);
  if (!read) return undefined;
  return (i) => {
    const items: unknown[] = [];
    for (let at = offsets[i]; at < offsets[i + 1]; at++) {
      const item = read(at);
      if (item === undefined) return undefined;
      items.push(item);
    }
    return items;
  };
}

/** Each field of a struct is a part, with as many values as there are structs. */
function structReader(
  { children }: ArrowData,
  types: readonly ArrowField[],
  bigint: BigIntMode,
): CellReader | undefined {
  const fields: { name: string; read: CellReader }[] = [];
  for (const [c, { name, type }] of types.entries()) {
    const part = children?.[c];
    const read = part && cellReader(part, type, bigint);
    // One object cannot hold two fields of the same name.
    if (!read || fields.some((field) => field.name === name)) return undefined;
    fields.push({ name, read });
  }
  return (i) => {
    const struct: SqlRow = {};
    for (const { name, read } of fields) {
      const value = read(i);
      if (value === undefined) return undefined;
      setOwn(struct, name, value);
    }
    return struct;
  };
}

/** Sets `row[key]` as its own property: `=` would set the prototype for a `__proto__` key. */
export function setOwn(row: SqlRow, key: string, value: unknown): void {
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

function exact(value: bigint): number | undefined {
  const number = Number(value);
  return Number.isSafeInteger(number) ? number : undefined;
}

function dateOf(millis: number): number | undefined {
  return Math.abs(millis) <= MAX_DATE ? millis : undefined;
}
