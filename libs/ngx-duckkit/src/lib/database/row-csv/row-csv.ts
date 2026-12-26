import { sqlIdentifier, sqlString } from '../../core/sql/sql';
import { foldCase } from '../catalog/catalog';
import { csvArguments } from '../csv/csv';
import { tableReader } from '../files/files';
import {
  JSON_TYPE,
  KIND_NAMES,
  KIND_TYPES,
  LINE_LIMIT,
  MAX_DEPTH,
  UNKNOWN_TYPE,
  WHOLE_TYPE,
  WIDER_KINDS,
} from './constants';
import { RowCsv, ValueKind, ValueShape } from './types';

/**
 * Writes the rows of an app as CSV, which DuckDB reads without an extension, as it does not JSON.
 * The types come from the values of all rows, but for the columns in `types`.
 *
 * Throws for what has no type, or more than one, and names the column.
 */
export function rowsToCsv(
  rows: readonly object[],
  types: Readonly<Record<string, string>> = {},
): RowCsv {
  const given = new Map(
    Object.entries(types).map(([name, type]) => [foldCase(name), type.trim()]),
  );
  const columns = new Map<string, ValueShape>();
  const columnOf = (name: string) => {
    const shape = shapeIn(columns, name);
    shape.type = given.get(foldCase(name));
    given.delete(foldCase(name));
    return shape;
  };
  // Plain loops, as this runs for each value on the main thread.
  for (let i = 0; i < rows.length; i++) {
    const row: unknown = rows[i];
    if (typeof row !== 'object' || row === null || Array.isArray(row))
      throw new TypeError(`the row at index ${i} is not an object.`);
    for (const name of Object.keys(row)) {
      const shape = columns.get(name) ?? columnOf(name);
      if (!shape.type) look(shape, (row as Record<string, unknown>)[name]);
    }
  }
  // Those that no row has.
  for (const name of Object.keys(types))
    if (given.has(foldCase(name))) columnOf(name);
  if (columns.size === 0)
    throw new TypeError(
      "there are none, so nobody knows the columns. Give them with `types`, such as { id: 'BIGINT', name: 'VARCHAR' }, or return `undefined` for no table.",
    );

  const entries = [...columns];
  let longest = '';
  let csv = '';
  for (const row of rows as readonly Record<string, unknown>[]) {
    let line = '';
    for (const [name, shape] of entries) {
      if (line) line += ',';
      // Not what every object has, such as `constructor`.
      line += Object.hasOwn(row, name) ? fieldOf(row[name], shape) : 'NULL';
    }
    if (line.length > longest.length) longest = line;
    csv += `${line}\n`;
  }

  const encoder = new TextEncoder();
  // A character takes up to three bytes.
  const bytes =
    longest.length * 3 < LINE_LIMIT ? 0 : encoder.encode(longest).length + 1;
  // Not from an object, which would put a column `2025` before the others.
  const columnTypes = entries.map(
    ([name, shape]) =>
      `${sqlString(name)}: ${sqlString(shape.type ?? typeOf(shape))}`,
  );
  const options = [
    ...csvArguments({
      header: false,
      delim: ',',
      quote: '"',
      escape: '"',
      nullstr: 'NULL',
      new_line: '\\n',
      max_line_size: bytes > LINE_LIMIT ? bytes : undefined,
    }),
    // DuckDB guesses nothing, and a text "NULL" stays one.
    'auto_detect = false',
    'allow_quoted_nulls = false',
    `columns = {${columnTypes.join(', ')}}`,
  ];
  return {
    data: encoder.encode(csv),
    reader: (path) => tableReader(path, 'csv', ...options),
  };
}

/** The shape of a column or field, which is new when no row had it before. */
function shapeIn(
  shapes: Map<string, ValueShape>,
  name: string,
  parent?: ValueShape,
): ValueShape {
  const found = shapes.get(name);
  if (found) return found;
  const column = parent?.column ?? name;
  for (const other of shapes.keys())
    if (foldCase(other) === foldCase(name))
      throw new TypeError(
        `${placeOf(column, parent?.path)} "${other}" and "${name}", which are one name for DuckDB.`,
      );
  const shape: ValueShape = {
    column,
    path: parent ? `${parent.path}.${name}` : name,
    depth: (parent?.depth ?? 0) + 1,
  };
  shapes.set(name, shape);
  return shape;
}

/** Takes the kind of one more value into the shape. */
function look(shape: ValueShape, given: unknown): void {
  const value = plainOf(given, shape);
  const kind = kindOf(value, shape);
  if (!kind) return;
  if (shape.kind !== kind) shape.kind = widerKind(shape, kind);
  if (kind !== 'list' && kind !== 'struct') return;

  if (shape.depth > MAX_DEPTH)
    throw new TypeError(
      `the column "${shape.column}" has objects without end, or more than ${MAX_DEPTH} in one another.`,
    );
  if (kind === 'list') {
    shape.item ??= {
      column: shape.column,
      path: `${shape.path}[]`,
      depth: shape.depth + 1,
    };
    for (const item of value as unknown[]) look(shape.item, item);
  } else {
    shape.fields ??= new Map();
    for (const [name, field] of Object.entries(value as object))
      look(shapeIn(shape.fields, name, shape), field);
  }
}

function widerKind(shape: ValueShape, kind: ValueKind): ValueKind {
  const { kind: before, column, path } = shape;
  if (!before) return kind;
  for (const kinds of WIDER_KINDS) {
    const places = [kinds.indexOf(before), kinds.indexOf(kind)];
    const wider = kinds[Math.max(...places)];
    if (wider && !places.includes(-1)) return wider;
  }
  const both = `${placeOf(column, path)} ${KIND_NAMES[before]} and ${KIND_NAMES[kind]}`;
  throw new TypeError(
    `${both}. Give its type with \`types\`, such as { ${JSON.stringify(column)}: 'VARCHAR' } for text.`,
  );
}

/** What an object of a class gives for JSON, as one for money or a day does. */
function plainOf(value: unknown, shape?: ValueShape, depth = 0): unknown {
  if (typeof value !== 'object' || value === null || value instanceof Date)
    return value;
  if (depth > MAX_DEPTH)
    throw new TypeError(
      shape
        ? `${placeOf(shape.column, shape.path)} objects without end, or more than ${MAX_DEPTH} toJSON() calls in one another.`
        : 'a value has toJSON() calls without end.',
    );
  const { toJSON } = value as { toJSON?: unknown };
  if (typeof toJSON !== 'function') return value;
  const next: unknown = toJSON.call(value);
  return next === value ? value : plainOf(next, shape, depth + 1);
}

/** The kind of a value, or `undefined` for `NULL`. */
function kindOf(
  value: unknown,
  { column, path }: ValueShape,
): ValueKind | undefined {
  switch (typeof value) {
    case 'undefined':
      return undefined;
    case 'number':
      // From 2^53 on, JavaScript no longer has every whole number.
      return Number.isSafeInteger(value) ? 'whole' : 'double';
    case 'bigint':
      if (BigInt.asIntN(64, value) === value) return 'bigint';
      if (BigInt.asIntN(128, value) === value) return 'huge';
      throw new RangeError(
        `${placeOf(column, path)} ${value}, which is too large for DuckDB.`,
      );
    case 'string':
      return 'text';
    case 'boolean':
      return 'boolean';
    case 'object':
      if (value === null) return undefined;
      if (value instanceof Date) return 'date';
      if (Array.isArray(value)) return 'list';
      if (!isCollection(value)) return 'struct';
  }
  const what = typeof value === 'object' ? className(value) : typeof value;
  throw new TypeError(
    `${placeOf(column, path)} a value of the kind ${what}, which has no type in DuckDB.`,
  );
}

function className(value: object | null): string {
  return value === null ? 'null' : (value.constructor?.name ?? 'object');
}

/** Whether an object has its values elsewhere than in fields. */
function isCollection(value: object): boolean {
  return (
    value instanceof Map ||
    value instanceof Set ||
    value instanceof ArrayBuffer ||
    ArrayBuffer.isView(value)
  );
}

function placeOf(column: string, path = column): string {
  const inside = path === column ? '' : `, in "${path}",`;
  return `the column "${column}"${inside} has`;
}

function typeOf({ kind, item, fields }: ValueShape): string {
  if (kind === 'list') return `${item ? typeOf(item) : UNKNOWN_TYPE}[]`;
  if (kind !== 'struct') return kind ? KIND_TYPES[kind] : UNKNOWN_TYPE;
  // DuckDB has no STRUCT without fields. The text is then `{}`.
  if (!fields?.size) return UNKNOWN_TYPE;
  const types = Array.from(
    fields,
    ([name, field]) => `${sqlIdentifier(name).text} ${typeOf(field)}`,
  );
  return `STRUCT(${types.join(', ')})`;
}

/** A value as it is in a line of the file. */
function fieldOf(given: unknown, shape: ValueShape): string {
  const value = plainOf(given, shape);
  if (typeof value === 'string') return quoted(value);
  const { column, type } = shape;
  const isNested =
    typeof value === 'object' && value !== null && !(value instanceof Date);
  if (type && isNested && JSON_TYPE.test(type))
    return quoted(
      JSON.stringify(value, (_, inner: unknown) =>
        typeof inner === 'bigint' ? String(inner) : inner,
      ),
    );
  const fraction =
    type && WHOLE_TYPE.test(type) ? fractionIn(value, shape) : undefined;
  if (fraction !== undefined)
    throw new TypeError(
      `the column "${column}" is ${type}, and has ${fraction}.`,
    );
  const text = textOf(value, shape);
  return isNested ? quoted(text) : text;
}

/** A number that DuckDB would round, if there is one. */
function fractionIn(
  given: unknown,
  shape: ValueShape,
  depth = 0,
): number | undefined {
  const value = plainOf(given, shape);
  if (Array.isArray(value)) {
    if (depth > MAX_DEPTH)
      throw new TypeError(
        `the column "${shape.column}" has objects without end, or more than ${MAX_DEPTH} in one another.`,
      );
    for (const item of value) {
      const found = fractionIn(item, shape, depth + 1);
      if (found !== undefined) return found;
    }
    return undefined;
  }
  return typeof value === 'number' && value % 1 !== 0 && !Number.isNaN(value)
    ? value
    : undefined;
}

/** A value as DuckDB casts it from text. */
function textOf(value: unknown, shape: ValueShape, depth = 0): string {
  switch (kindOf(value, shape)) {
    case undefined:
      return 'NULL';
    case 'double':
      return Number.isNaN(value) ? 'NULL' : String(value);
    case 'date': {
      const date = value as Date;
      // DuckDB takes no `+` before a year with five digits.
      return Number.isNaN(date.getTime())
        ? 'NULL'
        : date.toISOString().replace(/^\+0*/, '');
    }
    case 'list':
      if (depth > MAX_DEPTH)
        throw new TypeError(
          `the column "${shape.column}" has objects without end, or more than ${MAX_DEPTH} in one another.`,
        );
      return `[${(value as unknown[]).map((item) => nestedText(item, shape, depth + 1)).join(', ')}]`;
    case 'struct': {
      if (depth > MAX_DEPTH)
        throw new TypeError(
          `the column "${shape.column}" has objects without end, or more than ${MAX_DEPTH} in one another.`,
        );
      const fields = Object.entries(value as object).map(
        ([name, field]) =>
          `${nestedQuoted(name)}: ${nestedText(field, shape, depth + 1)}`,
      );
      return `{${fields.join(', ')}}`;
    }
    default:
      return String(value);
  }
}

function nestedText(given: unknown, shape: ValueShape, depth = 0): string {
  const value = plainOf(given, shape);
  const text = textOf(value, shape, depth);
  return typeof value === 'string' || (value instanceof Date && text !== 'NULL')
    ? nestedQuoted(text)
    : text;
}

function quoted(text: string): string {
  return `"${text.includes('"') ? text.replaceAll('"', '""') : text}"`;
}

/** In a list or an object, DuckDB reads text as it writes it itself, with `\` before a quote. */
function nestedQuoted(text: string): string {
  return `'${text.replace(/[\\']/g, '\\$&')}'`;
}
