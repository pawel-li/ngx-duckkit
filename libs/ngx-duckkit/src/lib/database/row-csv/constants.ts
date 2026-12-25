import { ValueKind } from './types';

/** The type in DuckDB for each kind, but for those that have others in them. */
export const KIND_TYPES = {
  whole: 'BIGINT',
  bigint: 'BIGINT',
  huge: 'HUGEINT',
  double: 'DOUBLE',
  text: 'VARCHAR',
  boolean: 'BOOLEAN',
  date: 'TIMESTAMP',
} satisfies Partial<Record<ValueKind, string>>;

/** The kinds as an error calls them. */
export const KIND_NAMES: Readonly<Record<ValueKind, string>> = {
  whole: 'numbers',
  bigint: 'bigints',
  huge: 'bigints',
  double: 'numbers that are not whole',
  text: 'text',
  boolean: 'booleans',
  date: 'dates',
  list: 'lists',
  struct: 'objects',
};

/** The kinds that a column can have together, the widest last. */
export const WIDER_KINDS: readonly (readonly ValueKind[])[] = [
  ['whole', 'bigint', 'huge'],
  ['whole', 'double'],
];

/** The type of a column whose values are all `null`. It can be compared with anything. */
export const UNKNOWN_TYPE = 'VARCHAR';

/** Types for whole numbers, and lists of them. For these, DuckDB would round 7.5. */
export const WHOLE_TYPE =
  /^(?:U?(?:TINY|SMALL|BIG|HUGE)?INT(?:EGER)?|INT\d+|LONG|SHORT|SIGNED)(?:\[\d*\])*$/i;

/** Types for text, in which an object is kept as JSON. */
export const JSON_TYPE = /^(?:VARCHAR|TEXT|STRING|JSON)$/i;

/** Objects deeper than this have one another in them, most likely, and so no end. */
export const MAX_DEPTH = 100;

/** The longest line that DuckDB reads from a CSV file unless told otherwise, in bytes. */
export const LINE_LIMIT = 2_000_000;
