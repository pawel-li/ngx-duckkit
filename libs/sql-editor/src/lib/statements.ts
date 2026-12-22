/** Statements that work as a subquery, `FROM (…)`. `EXPLAIN` and `PRAGMA` do not. */
const READS =
  /^[\s(]*(select|from|with|values|table|describe|desc|show|summarize|pivot|unpivot)\b/i;
/** `WITH` can also start one of these. As a column name it only costs the limit. */
const WRITES = /\b(insert|update|delete|merge)\b/i;

/** Comments, strings and quoted names, closed or not. */
const OPAQUE =
  /--[^\n]*|\/\*[\s\S]*?(?:\*\/|$)|'(?:[^']|'')*(?:'|$)|"(?:[^"]|"")*(?:"|$)|\$(\w*)\$[\s\S]*?(?:\$\1\$|$)/g;

/** What goes before a statement to limit its rows; `) LIMIT n` goes after it. */
const LIMIT_PREFIX = 'FROM (';

/** One statement of an SQL text, without its semicolon. */
export interface SqlStatement {
  readonly text: string;
  /** Where it starts in the text it came from. */
  readonly from: number;
  /** Whether it only returns rows, so that a limit can go around it. */
  readonly reads: boolean;
}

/** Splits SQL text at its semicolons, and leaves out what holds only spaces and comments. */
export function splitStatements(text: string): SqlStatement[] {
  // Comments as spaces and quoted parts as `_`, so that every index stays the same.
  const masked = text.replace(OPAQUE, (part) =>
    (/^(--|\/\*)/.test(part) ? ' ' : '_').repeat(part.length),
  );
  return [...masked.matchAll(/[^;]+/g)].flatMap(({ 0: part, index }) => {
    const code = part.trim();
    if (!code) return [];
    const from = index + part.indexOf(code);
    return {
      text: text.slice(from, from + code.length),
      from,
      reads: READS.test(code) && !WRITES.test(code),
    };
  });
}

/**
 * The statement with at most this many rows, so that `SELECT * FROM` a huge table does not fill
 * the browser's memory. DuckDB keeps the order of the statement inside.
 */
export function limitRows(statement: SqlStatement, limit: number): string {
  if (!Number.isInteger(limit) || limit < 0) {
    throw new RangeError(
      `[ngx-duckkit-sql-editor] The limit must be a whole number from 0, not ${limit}.`,
    );
  }
  return `${LIMIT_PREFIX}${statement.text}) LIMIT ${limit}`;
}

/** Turns a position in what {@link limitRows} gives into one in the statement. */
export function withoutLimit(
  statement: SqlStatement,
  position: number,
): number {
  return Math.min(
    Math.max(position - LIMIT_PREFIX.length, 0),
    statement.text.length,
  );
}
