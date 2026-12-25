import { EMPTY_LIST, SQL_QUERY } from './constants';
import { SqlInput, SqlParam, SqlQuery, SqlValue } from './types';

/**
 * Tagged template that turns interpolated values into bound parameters, so user input can
 * never change the shape of the query.
 *
 * - A plain value becomes a `?` placeholder.
 * - An array becomes a parenthesised list, for `IN`: `${[1, 2]}` gives `(?, ?)`. An empty array
 *   gives an empty list, so `IN` matches no row and `NOT IN` matches every row.
 * - Another `sql` fragment, or a query from {@link toSqlQuery}, is inlined with its own
 *   parameters, to build queries from parts. Nothing else is inlined.
 *
 * Values cannot stand in for identifiers (table or column names) or keywords; write those in
 * the template itself, or use {@link sqlIdentifier} for a name known only at run time.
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
export function sql(
  strings: TemplateStringsArray,
  ...values: readonly SqlValue[]
): SqlQuery {
  // The raw strings, not the cooked ones, which drop or mangle backslashes.
  const { raw } = strings;
  let text = raw[0];
  const params: SqlParam[] = [];

  values.forEach((value, i) => {
    if (isSqlQuery(value)) {
      text += value.text;
      params.push(...value.params);
    } else if (Array.isArray(value)) {
      const list = value as readonly SqlParam[];
      // `(NULL)` would match nothing with NOT IN too, as `x NOT IN (NULL)` is never true.
      text +=
        list.length === 0 ? EMPTY_LIST : `(${list.map(() => '?').join(', ')})`;
      params.push(...list);
    } else {
      text += '?';
      params.push(value as SqlParam);
    }
    text += raw[i + 1];
  });

  return tagged(text, params);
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
  return tagged(input.text, input.params);
}

function tagged(text: string, params: readonly SqlParam[]): SqlQuery {
  const query: SqlQuery = {
    text,
    params: Object.freeze([...params]),
    [SQL_QUERY]: true,
  };
  return Object.freeze(query);
}

/**
 * Whether two queries have the same text and the same values, with `Date`s compared by time.
 * `sqlResource()` uses it to skip a query that did not change.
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
          Object.is(value.getTime(), other.getTime()))
      );
    })
  );
}
