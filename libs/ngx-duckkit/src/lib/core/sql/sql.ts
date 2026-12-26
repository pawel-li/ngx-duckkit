import { EMPTY_LIST, SQL_PLACES, SQL_QUERY } from './constants';
import {
  PlacedQuery,
  SqlInput,
  SqlParam,
  SqlQuery,
  SqlTag,
  SqlValue,
} from './types';

/**
 * Tagged template that keeps interpolated values apart from the SQL, so user input can never
 * change the shape of the query.
 *
 * - A plain value becomes a `?` placeholder. {@link SqlParam} says what DuckDB gets for it.
 * - An array becomes a parenthesised list, for `IN`: `${[1, 2]}` gives `(?, ?)`. An empty array
 *   gives an empty list, so `IN` matches no row and `NOT IN` matches every row.
 * - Another `sql` fragment, or a query from {@link toSqlQuery}, is inlined with its own
 *   parameters, to build queries from parts. Nothing else is inlined.
 *
 * Values cannot stand in for identifiers (table or column names) or keywords; write those in
 * the template itself, or use {@link sqlIdentifier} for a name known only at run time. Join a
 * list of fragments with {@link sqlJoin}. Where DuckDB takes no value, as in `CREATE VIEW`, use
 * `sqlLiteral()`.
 *
 * Throws a `TypeError` for what is no value, such as an object, a signal or an invalid `Date`.
 *
 * The SQL text is taken as written, from the template's raw strings, so a backslash reaches
 * DuckDB as it would from a `.sql` file: `'\d+'` stays a regular expression for digits, where a
 * plain template literal would make it `'d+'`. A backtick or `${` cannot be written in the text;
 * bind them as values.
 *
 * @example
 * ```ts
 * const rows = await inject(DuckDB).query(sql`SELECT * FROM orders WHERE region = ${region}`);
 * ```
 *
 * Inside `sqlResource()` the tag is handed to the query function, so it needs no import:
 * ``sqlResource(({ sql }) => sql`…`)``.
 */
// eslint-disable-next-line no-restricted-syntax -- Tagged template function with `.join` attached.
export const sql: SqlTag = /* @__PURE__ */ (() => {
  const tag = (
    strings: TemplateStringsArray,
    ...values: readonly SqlValue[]
  ): SqlQuery => compose(values, strings.raw);
  return Object.assign(tag, { join: sqlJoin });
})();

/**
 * Joins parts of a query with a comma, or with a `separator` such as `` sql` AND ` ``. A part is
 * what the {@link sql} tag takes: a fragment, a value, or a list, as for the rows of `VALUES`.
 * Without parts it gives an empty fragment.
 *
 * @example
 * ```ts
 * const filters = [sql`amount >= ${min}`];
 * if (region) filters.push(sql`region = ${region}`);
 * sql`SELECT * FROM orders WHERE ${sqlJoin(filters, sql` AND `)}`;
 *
 * sql`INSERT INTO regions (id, name) VALUES ${sqlJoin([[1, 'EMEA'], [2, 'APAC']])}`;
 * ```
 */
export function sqlJoin(
  parts: readonly SqlValue[],
  separator: SqlQuery = toSqlQuery(', '),
): SqlQuery {
  return compose(parts.flatMap((part, i) => (i ? [separator, part] : [part])));
}

/** A query from `values`, with the texts that go before, between and after them. */
function compose(
  values: readonly SqlValue[],
  texts: readonly string[] = [],
): SqlQuery {
  let text = texts[0] ?? '';
  const params: SqlParam[] = [];
  const at: number[] = [];
  const add = (value: unknown) => {
    params.push(checked(value));
    at.push(text.length);
    text += '?';
  };

  values.forEach((value, i) => {
    if (isSqlQuery(value)) {
      // No `push(...params)`: a list can have more values than a call can have arguments.
      placesOf(value).forEach((place, j) => {
        params.push(value.params[j]);
        at.push(place < 0 ? place : text.length + place);
      });
      text += value.text;
    } else if (Array.isArray(value) && value.length > 0) {
      value.forEach((item, j) => {
        text += j ? ', ' : '(';
        add(item);
      });
      text += ')';
    } else if (Array.isArray(value)) {
      // `(NULL)` would match nothing with NOT IN too, as `x NOT IN (NULL)` is never true.
      text += EMPTY_LIST;
    } else {
      add(value);
    }
    text += texts[i + 1] ?? '';
  });

  return tagged(text, params, at);
}

function checked(value: unknown): SqlParam {
  const problem = problemOf(value);
  if (problem) throw new TypeError(`[ngx-duckkit] ${problem}`);
  return value as SqlParam;
}

/** Why something cannot be a value, and what can. DuckDB would only say that some value is wrong. */
function problemOf(value: unknown): string | undefined {
  if (typeof value === 'function')
    return 'A function is not a value for SQL. If it is a signal, call it, as in ${region()}.';
  if (typeof value === 'symbol') return 'A symbol is not a value for SQL.';
  if (isSqlQuery(value))
    return 'A list of values has a query in it. Join queries with sqlJoin().';
  if (Array.isArray(value))
    return 'A list of values has a list in it. For the rows of VALUES, use sqlJoin(rows).';
  if (typeof value !== 'object' || value === null) return undefined;
  if (value instanceof Uint8Array) return undefined;

  // JSON has a text for a Date, and for what an app may have in its place, such as a Moment.
  const { toJSON } = value as { toJSON?: unknown };
  const json: unknown =
    typeof toJSON === 'function' ? toJSON.call(value) : value;
  if (json === null)
    return 'A Date in the query is invalid. If there is no date, pass null.';
  if (
    typeof json === 'object' ||
    typeof json === 'function' ||
    typeof json === 'symbol'
  )
    return 'An object is not a value for SQL. Pass one of its properties, or JSON.stringify() it.';
  return undefined;
}

/**
 * A table, column or schema name for the {@link sql} tag, quoted so that it can only ever be a
 * name. Values cannot stand in for names, so use this for one that is known only at run time.
 * Several parts make a qualified name: `sqlIdentifier('main', 'orders')` is `"main"."orders"`.
 *
 * @example
 * ```ts
 * sql`SELECT * FROM ${sqlIdentifier(table)} WHERE id = ${id}`
 * ```
 */
export function sqlIdentifier(...parts: [string, ...string[]]): SqlQuery {
  return tagged(
    parts.map((part) => `"${part.replaceAll('"', '""')}"`).join('.'),
    [],
  );
}

/** Text as a string in SQL. For where DuckDB takes no bound value, such as the path of a file. */
export function sqlString(text: string): string {
  return `'${text.replaceAll("'", "''")}'`;
}

/** Whether `value` is a query built by {@link sql} or {@link toSqlQuery}, from any copy of this library. */
export function isSqlQuery(value: unknown): value is SqlQuery {
  return typeof value === 'object' && value !== null && SQL_QUERY in value;
}

/**
 * Normalises SQL text, or a {@link SqlQueryInit} written by hand, to a frozen {@link SqlQuery}.
 * `undefined` is passed through, so a resource can stay idle.
 *
 * Use it to run SQL text that is built at run time and that you trust as a whole, such as a
 * query typed into an SQL editor. Nothing in the text is bound, so never paste values into it:
 * use the {@link sql} tag for those.
 */
export function toSqlQuery(input: SqlInput): SqlQuery;
export function toSqlQuery(input: SqlInput | undefined): SqlQuery | undefined;
export function toSqlQuery(input: SqlInput | undefined): SqlQuery | undefined {
  if (input === undefined) return undefined;
  if (typeof input === 'string') return tagged(input, []);
  if (isSqlQuery(input)) return input;
  return tagged(input.text, input.params.map(checked));
}

function tagged(
  text: string,
  params: readonly SqlParam[],
  at?: readonly number[],
): SqlQuery {
  const query: PlacedQuery = {
    text,
    params: Object.freeze([...params]),
    [SQL_QUERY]: true,
    ...(at?.length && { [SQL_PLACES]: { text, at } }),
  };
  return Object.freeze(query);
}

/** A query without the spaces and semicolons at its end, to put it into another one. */
export function trimQuery(query: SqlQuery): SqlQuery {
  const text = query.text.replace(/[\s;]+$/, '');
  return tagged(text, query.params, placesOf(query));
}

/** Where the `?` of each value is in the text of a query, or -1 if only its author knows. */
export function placesOf(query: PlacedQuery): readonly number[] {
  const { text, at } = query[SQL_PLACES] ?? {};
  return at && text === query.text && at.length === query.params.length
    ? at
    : query.params.map(() => -1);
}

/**
 * Whether two queries have the same text and the same values, with `Date`s compared by time and
 * bytes one by one. `sqlResource()` uses it to skip a query that did not change.
 */
export function sameQuery(a: SqlQuery, b: SqlQuery): boolean {
  return (
    a.text === b.text &&
    a.params.length === b.params.length &&
    a.params.every((value, i) => {
      const other = b.params[i];
      return (
        Object.is(value, other) ||
        (value instanceof Date &&
          other instanceof Date &&
          Object.is(value.getTime(), other.getTime())) ||
        (value instanceof Uint8Array &&
          other instanceof Uint8Array &&
          value.length === other.length &&
          value.every((byte, j) => byte === other[j]))
      );
    })
  );
}
