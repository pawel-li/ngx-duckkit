import { BlockingConnection, startBlockingDuckDB } from '@ngx-duckkit/testing';
import { limitRows, splitStatements, withoutLimit } from './statements';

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
    ['in an unclosed string', "SELECT 'a; SELECT 2", ["SELECT 'a; SELECT 2"]],
    ['with nothing in it', ' ;\n-- x\n; /* y', []],
    ['empty', '', []],
  ])('%s', (_, text, expected) => {
    expect(texts(text)).toEqual(expected);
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
  ])('%s: reads is %s', (text, reads) => {
    expect(splitStatements(text)[0].reads).toBe(reads);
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
});
