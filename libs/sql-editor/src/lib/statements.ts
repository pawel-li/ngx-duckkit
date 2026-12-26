/** Statements that work as a subquery, `FROM (…)`. `EXPLAIN` and `PRAGMA` do not. */
const READS =
  /^(?:select|from|with|values|table|describe|desc|show|summarize|pivot|unpivot)\b/i;

/** Statements that open a transaction. */
const BEGINS = /^(begin|start\s+transaction)\b/i;

/** Statements that end one, and keep or undo what is in it. */
const COMMITS = /^(commit|end)\b/i;
const ROLLS_BACK = /^(rollback|abort)\b/i;

/** Line comments, strings and quoted names, closed or not, and where a block comment starts. */
const OPAQUE =
  /--[^\n\r]*|\/\*|\be'(?:[^'\\]|''|\\[\s\S])*(?:'|$)|'(?:[^']|'')*(?:'|$)|"(?:[^"]|"")*(?:"|$)|(?<![\w$])\$(\w*)\$[\s\S]*?(?:\$\1\$|$)/gi;

/** What goes before a statement to limit its rows; `) LIMIT n` or `) LIMIT ALL` goes after it. */
const LIMIT_PREFIX = 'FROM (';

/** One statement of an SQL text, without its semicolon. */
export interface SqlStatement {
  readonly text: string;
  /** The text with comments as spaces and quoted parts as `_`, each as long as it was. */
  readonly code: string;
  /** Where it starts in the text it came from. */
  readonly from: number;
  /** Whether it only returns rows, so that a limit can go around it. */
  readonly reads: boolean;
  /** Whether it opens a transaction. */
  readonly begins: boolean;
  /** Whether it ends a transaction, and keeps what is in it. */
  readonly commits: boolean;
  /** Whether it ends a transaction, and undoes what is in it. */
  readonly rollsBack: boolean;
}

function mask(text: string): string {
  let masked = '';
  const opaque = new RegExp(OPAQUE);
  for (let match; (match = opaque.exec(text)); ) {
    const { 0: part, index } = match;
    const comment = part.startsWith('/*');
    const end = comment ? commentEnd(text, index) : index + part.length;
    const blank = comment || part.startsWith('--');
    masked +=
      text.slice(masked.length, index) +
      (blank ? ' ' : '_').repeat(end - index);
    // Past the whole block comment: a quote in it opens no string.
    opaque.lastIndex = end;
  }
  return masked + text.slice(masked.length);
}

/** Where the block comment that starts at `from` ends. DuckDB lets one hold others. */
function commentEnd(text: string, from: number): number {
  let depth = 0;
  for (const { 0: edge, index } of text.slice(from).matchAll(/\/\*|\*\//g)) {
    depth += edge === '/*' ? 1 : -1;
    if (depth === 0) return from + index + edge.length;
  }
  return text.length;
}

/** Splits SQL text at its semicolons, and leaves out what holds only spaces and comments. */
export function splitStatements(text: string): SqlStatement[] {
  // Comments as spaces and quoted parts as `_`, so that every index stays the same.
  const masked = mask(text);
  return [...masked.matchAll(/[^;]+/g)].flatMap(({ 0: part, index }) => {
    const code = part.trim();
    if (!code) return [];
    const from = index + part.indexOf(code);
    return {
      text: text.slice(from, from + code.length),
      code,
      from,
      reads: isReadCode(code),
      begins: BEGINS.test(code),
      commits: COMMITS.test(code),
      rollsBack: ROLLS_BACK.test(code),
    };
  });
}

function isReadCode(code: string): boolean {
  let trimmed = code.trim();
  while (trimmed.startsWith('(')) {
    const close = matchingParen(trimmed, 0);
    if (close < 0) return false;
    if (close === trimmed.length - 1) {
      trimmed = trimmed.slice(1, -1).trim();
    } else {
      return isReadCode(trimmed.slice(1, close));
    }
  }
  if (/^with\b/i.test(trimmed)) return afterWith(trimmed);
  return READS.test(trimmed);
}

function matchingParen(text: string, open: number): number {
  let depth = 0;
  for (let i = open; i < text.length; i += 1) {
    if (text[i] === '(') depth += 1;
    else if (text[i] === ')') {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function afterWith(code: string): boolean {
  let i = 4;
  while (i < code.length) {
    const open = code.indexOf('(', i);
    if (open < 0) return false;
    const close = matchingParen(code, open);
    if (close < 0) return false;
    const before = code.slice(i, open).trim();
    const isBody = /\bas(?:\s+(?:not\s+)?materialized)?$/i.test(before);
    if (isBody && !isReadCode(code.slice(open + 1, close))) return false;
    i = close + 1;
    while (i < code.length && /\s/.test(code.charAt(i))) i += 1;
    if (code[i] === ',') {
      i += 1;
      continue;
    }
    if (!isBody && /^(?:as|using)\b/i.test(code.slice(i))) continue;
    if (!isBody) return false;
    return isReadCode(code.slice(i));
  }
  return false;
}

/** Checks that a row limit is a whole number from 0. */
export function assertLimit(limit: number): void {
  if (!Number.isInteger(limit) || limit < 0) {
    throw new RangeError(
      `[ngx-duckkit-sql-editor] The limit must be a whole number from 0, not ${limit}.`,
    );
  }
}

/**
 * The statement with at most this many rows, so that `SELECT * FROM` a huge table does not fill
 * the browser's memory. DuckDB keeps the order of the statement inside.
 *
 * Without a limit it has all rows. DuckDB then still gives a second column with the same name one
 * of its own, as in a join of two tables with an `id`.
 */
export function limitRows(statement: SqlStatement, limit?: number): string {
  if (limit === undefined) return `${LIMIT_PREFIX}${statement.text}) LIMIT ALL`;
  assertLimit(limit);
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

/**
 * DuckDB's message for an error at `position` in the statement, without what {@link limitRows} puts
 * after it: DuckDB quotes that as the end of a string that is not closed, and blames its bracket
 * for a statement that ends too early. One that closes more brackets than it opens is to blame
 * itself.
 */
export function withoutLimitText(
  statement: SqlStatement,
  message: string,
  position: number,
): string {
  const own = message.replace(/\) LIMIT (?:\d+|ALL)"$/, '"');
  const count = (bracket: string) => statement.code.split(bracket).length;
  return position < statement.text.length || count(')') > count('(')
    ? own
    : own.replace(/at or near "\)"$/, 'at end of input');
}
