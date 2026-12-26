import { BlockingConnection, startBlockingDuckDB } from '@ngx-duckkit/testing';
import {
  limitRows,
  splitStatements,
  withoutLimit,
  withoutLimitText,
} from './statements';

const texts = (text: string) => splitStatements(text).map((s) => s.text);

describe('splitStatements', () => {
  it.each([
    ['one', 'SELECT 1', ['SELECT 1']],
    ['one with a semicolon', 'SELECT 1;', ['SELECT 1']],
    ['several', 'SELECT 1; SELECT 2 ;;', ['SELECT 1', 'SELECT 2']],
    ['in a string', "SELECT ';'; SELECT 2", ["SELECT ';'", 'SELECT 2']],
    ['after an escaped quote', "SELECT 'it''s;'", ["SELECT 'it''s;'"]],
    ['in a quoted name', 'SELECT 1 AS "a;b"', ['SELECT 1 AS "a;b"']],
    [
      'in dollar quotes',
      'SELECT $$;$$, $a$;$$;$a$',
      ['SELECT $$;$$, $a$;$$;$a$'],
    ],
    [
      'in tagged dollar quotes with comment syntax',
      'SELECT $tag$a; /* not comment */ b$tag$; SELECT 2',
      ['SELECT $tag$a; /* not comment */ b$tag$', 'SELECT 2'],
    ],
    ['in a line comment', '-- a; b\nSELECT 1 -- c;', ['SELECT 1']],
    ['in a block comment', '/* a; */ SELECT /* ; */ 1', ['SELECT /* ; */ 1']],
    [
      'after a backslash in an escape string',
      "SELECT E'it\\'s; ok'; SELECT 2",
      ["SELECT E'it\\'s; ok'", 'SELECT 2'],
    ],
    [
      'after a backslash in a plain string',
      "SELECT 'a\\'; SELECT 2",
      ["SELECT 'a\\'", 'SELECT 2'],
    ],
    [
      'in a comment inside a comment',
      '/* a /* b */ ; c */ SELECT 1; SELECT 2',
      ['SELECT 1', 'SELECT 2'],
    ],
    [
      'in a string after a comment with an apostrophe',
      "/* don't */ DELETE FROM a WHERE b = 'x; y'",
      ["DELETE FROM a WHERE b = 'x; y'"],
    ],
    [
      'in a quoted name after a comment with a quote',
      '/* 5" */ SELECT 1; SELECT 2 AS "a;b"',
      ['SELECT 1', 'SELECT 2 AS "a;b"'],
    ],
    [
      'in dollar quotes after a comment with them',
      '/* $$ */ SELECT 1; SELECT $$a;b$$',
      ['SELECT 1', 'SELECT $$a;b$$'],
    ],
    [
      'in a string after an apostrophe in a comment inside a comment',
      "/* a /* it's */ b */ SELECT 'x;y'; SELECT 2",
      ["SELECT 'x;y'", 'SELECT 2'],
    ],
    [
      'after two comments with an apostrophe each',
      "/* it's */ SELECT 1; /* it's */ SELECT 2",
      ['SELECT 1', 'SELECT 2'],
    ],
    [
      'around dashes in a comment',
      '/* -- */ SELECT 1; SELECT 2',
      ['SELECT 1', 'SELECT 2'],
    ],
    [
      'after the start of a comment in a string',
      "SELECT '/*'; SELECT '*/'",
      ["SELECT '/*'", "SELECT '*/'"],
    ],
    ['in an unclosed string', "SELECT 'a; SELECT 2", ["SELECT 'a; SELECT 2"]],
    ['with nothing in it', ' ;\n-- x\n; /* y', []],
    ['empty', '', []],
  ])('%s', (_, text, expected) => {
    expect(texts(text)).toEqual(expected);
  });

  it.each([
    ['ROLLBACK', false, true],
    ['/* no */ rollback transaction', false, true],
    ['ABORT', false, true],
    ['COMMIT', true, false],
    ['end transaction', true, false],
    ['BEGIN', false, false],
    ["SELECT 'rollback'", false, false],
  ])('knows how %s ends a transaction', (text, commits, rollsBack) => {
    expect(splitStatements(text)).toMatchObject([{ commits, rollsBack }]);
  });

  it('says where each one starts', () => {
    const text = '-- first\nSELECT 1;\n  SELECT 2';
    for (const statement of splitStatements(text)) {
      expect(text.startsWith(statement.text, statement.from)).toBe(true);
    }
  });

  it.each([
    ['WITH a AS (SELECT 1) FROM a', true],
    ['(select 1)', true],
    ['INSERT INTO a VALUES (1)', false],
    ['WITH a AS (SELECT 1) INSERT INTO b FROM a', false],
    ['CREATE TABLE a AS SELECT 1', false],
    ['EXPLAIN SELECT 1', false],
    ["SELECT 'delete'", true],
    ["/* don't */ SELECT 'a'", true],
    ["/* it's */ WITH a AS (SELECT 'b') INSERT INTO c FROM a", false],
    ['SELECT id, update, delete, insert, merge FROM events', true],
    ['SELECT delete FROM events', true],
    ['SELECT * FROM range(100) AS t(delete)', true],
    ['SELECT * FROM update', true],
    ['WITH a(delete) AS (SELECT 1) SELECT delete FROM a', true],
    [
      'WITH RECURSIVE a(id) USING KEY (id) AS MATERIALIZED (SELECT 1) SELECT * FROM a',
      true,
    ],
    ['(SELECT 1) UNION (SELECT 2)', true],
    ['WITH a AS (SELECT 1) UPDATE t SET x = 1', false],
    ['WITH a AS (SELECT 1) DELETE FROM t', false],
    [
      'WITH a AS (SELECT 1) MERGE INTO t USING a ON t.id = a.id WHEN MATCHED THEN DELETE',
      false,
    ],
    [
      'WITH a AS (SELECT 1), b AS NOT MATERIALIZED (SELECT 2) INSERT INTO t FROM b',
      false,
    ],
    ['WITH a AS (DELETE FROM t RETURNING *) SELECT * FROM a', false],
  ])('%s: reads is %s', (text, reads) => {
    expect(splitStatements(text)[0].reads).toBe(reads);
  });

  it('drops an unclosed block comment with no statements', () => {
    expect(splitStatements('/* unclosed SELECT 1')).toEqual([]);
  });
});

describe('limitRows', () => {
  let connection: BlockingConnection;
  beforeAll(async () => {
    connection = (await startBlockingDuckDB()).connect();
    connection.query('CREATE TABLE ducks AS SELECT i FROM range(50) t(i)');
  });
  const limited = (text: string, limit: number) =>
    connection.query(limitRows(splitStatements(text)[0], limit));

  it.each([
    'SELECT * FROM ducks',
    'FROM ducks -- all of them',
    'WITH d AS (FROM ducks) SELECT * FROM d',
    '(SELECT * FROM ducks)',
    'VALUES (1), (2), (3), (4)',
    'TABLE ducks',
    'SUMMARIZE SELECT 1 a, 2 b, 3 c, 4 d',
    'DESCRIBE SELECT 1 a, 2 b, 3 c, 4 d',
    'SELECT i -- the id\nFROM ducks',
    'SELECT * FROM ducks LIMIT 40',
  ])('DuckDB returns at most the limit: %s', (text) => {
    expect(limited(text, 3).numRows).toBe(3);
  });

  it('keeps the order, and results that are shorter', () => {
    const last = limited('SELECT i FROM ducks ORDER BY i DESC', 2);
    expect(Number(last.getChildAt(0)?.get(0))).toBe(49);
    expect(limited('FROM ducks WHERE i < 2', 10).numRows).toBe(2);
  });

  it.each([-1, 1.5, NaN, Infinity])('refuses the limit %s', (limit) => {
    expect(() => limited('FROM ducks', limit)).toThrow(RangeError);
  });

  it('takes positions back to the statement, also from what was added', () => {
    const [statement] = splitStatements('SELECT nope');
    const text = limitRows(statement, 5);
    expect(withoutLimit(statement, text.indexOf('nope'))).toBe(7);
    expect(withoutLimit(statement, 0)).toBe(0);
    expect(withoutLimit(statement, text.length)).toBe(11);
  });

  it.each([
    ["SELECT 'a", 7, `near "'a) LIMIT 6"`, `near "'a"`],
    // Only the last one was added.
    [
      "SELECT 'a) LIMIT 6",
      7,
      `near "'a) LIMIT 6) LIMIT 6"`,
      `near "'a) LIMIT 6"`,
    ],
    ['SELECT 1 +', 10, 'error at or near ")"', 'error at end of input'],
    ["SELECT ')' +", 12, 'error at or near ")"', 'error at end of input'],
    ['SELECT 1)', 9, 'error at or near ")"', 'error at or near ")"'],
    ['SELECT ) + 1', 7, 'error at or near ")"', 'error at or near ")"'],
  ])(
    'takes what was added out of the message for %s',
    (text, position, message, own) => {
      const [statement] = splitStatements(text);
      expect(withoutLimitText(statement, message, position)).toBe(own);
    },
  );
});
