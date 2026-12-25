import { MAX_BOUND_SIZE, MAX_BOUND_VALUES } from './constants';
import { toSentQuery } from './sent-query';
import { sql, sqlJoin, toSqlQuery } from './sql';
import { SqlQuery } from './types';

// What DuckDB makes of these texts is in values.spec.ts, beside the DuckDB service.
describe('toSentQuery', () => {
  const textOf = (query: SqlQuery) => toSentQuery(query).text;

  it.each([
    [0, '0'],
    [-0, '0'],
    [42, '42'],
    [-5, '(-5)'],
    [Number.MAX_SAFE_INTEGER, '9007199254740991'],
    [2 ** 53, '9.007199254740992e+15'],
    [0.5, '5e-1'],
    [-1.25, '(-1.25e+0)'],
    [1e21, '1e+21'],
    [Number.MIN_VALUE, '5e-324'],
    [7n, '7'],
    [-(2n ** 64n), '(-18446744073709551616)'],
    [2n ** 127n - 1n, '170141183460469231731687303715884105727'],
    [null, 'NULL'],
    [undefined, 'NULL'],
    [NaN, 'NULL'],
    [new Uint8Array([0, 1, 255]), "from_base64('AAH/')"],
    [new Uint8Array(0), "from_base64('')"],
  ])('writes %s into the text as %s', (value, literal) => {
    const query = sql`SELECT ${value} AS v`;

    expect(toSentQuery(query)).toMatchObject({
      text: `SELECT ${literal} AS v`,
      params: [],
    });
    expect(query).toMatchObject({ text: 'SELECT ? AS v', params: [value] });
  });

  it.each([
    ["it's", "it's"],
    [true, true],
    [new Date(0), '1970-01-01T00:00:00.000Z'],
    [Infinity, 'Infinity'],
    [-Infinity, '-Infinity'],
    [2n ** 127n, (2n ** 127n).toString()],
    // Half an emoji, which has no UTF-8.
    ['a\ud83e', 'a\ufffd'],
    ['a🦆', 'a🦆'],
  ])('binds %s', (value, bound) => {
    expect(toSentQuery(sql`SELECT ${value} AS v`)).toMatchObject({
      text: 'SELECT $1 AS v',
      params: [bound],
    });
  });

  it('binds by number, from lists and fragments too', () => {
    const where = sql`id IN ${[1, 2]} AND name IN ${['a', null, 'b']}`;
    const sent = toSentQuery(
      sql`SELECT ${'x'}, ${3} WHERE ${where} AND ok = ${true} LIMIT ${10}`,
    );

    expect(sent).toMatchObject({
      text: 'SELECT $1, 3 WHERE id IN (1, 2) AND name IN ($2, NULL, $3) AND ok = $4 LIMIT 10',
      params: ['x', 'a', 'b', true],
    });
  });

  it('keeps a value apart from the names and numbers beside it', () => {
    expect(textOf(sql`SELECT 1 LIMIT${5}OFFSET${2}`)).toBe(
      'SELECT 1 LIMIT 5 OFFSET 2',
    );
    expect(textOf(sql`SELECT ${1}${2}, x[${3}], -${-4}, ${5}::INT`)).toBe(
      'SELECT 1  2, x[ 3 ], - (-4), 5 ::INT',
    );
    expect(textOf(sql`SELECT name LIKE${'a'}ESCAPE${'b'}`)).toBe(
      'SELECT name LIKE $1 ESCAPE $2',
    );
  });

  describe('a query written by hand', () => {
    it('binds every value, as DuckDB-WASM takes it', () => {
      const params = ['a', 1.5, 5n, 2n ** 60n, null, undefined, NaN, false];

      expect(
        toSentQuery(toSqlQuery({ text: 'SELECT ?, $2', params })),
      ).toMatchObject({
        text: 'SELECT ?, $2',
        params: ['a', 1.5, 5, '1152921504606846976', null, null, null, false],
      });
    });

    it('binds its values also as a part of another query, whose own it writes', () => {
      const part = toSqlQuery({ text: 'price > ?', params: [5] });

      expect(
        toSentQuery(sql`SELECT ${1} WHERE ${part} AND ${part} LIMIT ${2}`),
      ).toMatchObject({
        text: 'SELECT 1 WHERE price > ? AND price > ? LIMIT 2',
        params: [5, 5],
      });
      // No numbers then: DuckDB would count from 1 for the part too.
      expect(
        toSentQuery(sql`SELECT ${'a'} WHERE ${part} AND ${true}`),
      ).toMatchObject({
        text: 'SELECT ? WHERE price > ? AND ?',
        params: ['a', 5, true],
      });
    });

    it('refuses bytes, which DuckDB-WASM cannot bind', () => {
      const params = [new Uint8Array(1)];

      expect(() =>
        toSentQuery(toSqlQuery({ text: 'SELECT ?', params })),
      ).toThrow(/cannot bind bytes.* sql tag/);
    });
  });

  it('knows a copy of a query, but not one with another text', () => {
    const query = sql`SELECT ${1}, ${'a'}`;

    expect(toSentQuery({ ...query })).toMatchObject({
      text: 'SELECT 1, $1',
      params: ['a'],
    });
    expect(toSentQuery({ ...query, params: [2, 'b'] })).toMatchObject({
      text: 'SELECT 2, $1',
      params: ['b'],
    });
    const text = 'SELECT ?::INT, ?';
    expect(toSentQuery({ ...query, text })).toMatchObject({
      text,
      params: [1, 'a'],
    });
  });

  it('leaves a `?` without a value to DuckDB, which says that one is missing', () => {
    // With `$1` it would have the value of the other one.
    const query = sql`SELECT ?, ${'a'}, ${1}`;

    expect(toSentQuery(query)).toMatchObject({
      text: 'SELECT ?, ?, 1',
      params: ['a'],
    });
    expect(textOf(sql`SELECT '?', ${'a'} -- ?`)).toBe("SELECT '?', $1 -- ?");
  });

  it.each([
    [
      'a line comment',
      sql`SELECT 1 -- ${1}, ${'a'}
      , ${'b'}`,
    ],
    ['a block comment', sql`SELECT 1 /* it's ${1}, ${'a'} */, ${'b'}`],
    ['nested comments', sql`SELECT 1 /* /* */ ${1}, ${'a'} */, ${'b'}`],
  ])('leaves out the values in %s', (_, query) => {
    expect(toSentQuery(query)).toMatchObject({
      text: query.text.replace(/\?$/, () => '$1'),
      params: ['b'],
    });
  });

  it.each([
    ["LIKE '%?%'", sql`SELECT name LIKE '%${5}%'`],
    ["'it''s ?'", sql`SELECT 'it''s ${'a'}'`],
    ['"col_?"', sql`SELECT "col_${1}" FROM t`],
    [String.raw`E'it\'s ?'`, sql`SELECT E'it\'s ${1}'`],
    ['$$ ? $$', sql`SELECT $$ ${1} $$`],
    ["$a$ $$ ' ? $a$", sql`SELECT $a$ $$ ' ${1} $a$`],
    ["'-- ?", sql`SELECT '-- ${1}`],
  ])('refuses a value in quotes: %s', (_, query) => {
    expect(() => toSentQuery(query)).toThrow(TypeError);
    expect(() => toSentQuery(query)).toThrow(/value is in quotes: .*\?/);
  });

  it('is not misled by quotes in comments, comments in quotes, and names with an E or a $', () => {
    const query = sql`SELECT '--', ${1} /* ' " $$ */, "/*", ${2} -- '
      , type'\', ${3}, a$b$, ${4}, $$'$$, ${5}, 'a''', ${6}, E'\'', ${7}`;

    expect(toSentQuery(query).params).toEqual([]);
    expect(textOf(query)).toBe(
      query.params.reduce<string>(
        (text, value) => text.replace('?', String(value)),
        query.text,
      ),
    );
  });

  describe('with too much to bind', () => {
    // The brackets and quotes of the JSON count too.
    const most = 'x'.repeat(MAX_BOUND_SIZE - 4);

    it('binds as much as is safe, and writes all values into the text above that', () => {
      const bound = toSentQuery(sql`SELECT ${most} AS v`);
      expect(bound).toMatchObject({ text: 'SELECT $1 AS v', params: [most] });

      const written = toSentQuery(
        sql`SELECT ${`${most}'`} AS v, ${true}, ${new Date(0)}, ${Infinity}`,
      );
      expect(written).toMatchObject({
        text: `SELECT '${most}''' AS v, true, '1970-01-01T00:00:00.000Z', 'Infinity'`,
        params: [],
      });
    });

    it('counts the bytes that DuckDB-WASM gets, not the characters', () => {
      // Each is three bytes in UTF-8, or six as an escape in JSON.
      for (const character of ['€', '\u0001']) {
        const text = character.repeat(MAX_BOUND_SIZE / 2.5);
        expect(toSentQuery(sql`SELECT ${text}`).params).toEqual([]);
      }
    });

    it('binds as many values as a call can have arguments, and writes more into the text', () => {
      const flags = Array<boolean>(MAX_BOUND_VALUES).fill(true);

      expect(toSentQuery(sql`SELECT ${flags}`).params).toEqual(flags);
      expect(toSentQuery(sql`SELECT ${[...flags, false]}`)).toMatchObject({
        text: `SELECT (${flags.join(', ')}, false)`,
        params: [],
      });
    });

    it('writes what quotes would lose as Base64', () => {
      for (const lost of ['\0', '\u00a0', '\u200b']) {
        const text = `${most}${lost}`;
        const base64 = Buffer.from(text).toString('base64');
        expect(textOf(sql`SELECT ${text}`)).toBe(
          `SELECT decode(from_base64('${base64}'))`,
        );
      }
    });

    it('refuses values that nobody knows the places of', () => {
      const params = [`${most}x`];
      const query = toSqlQuery({ text: 'SELECT ?', params });

      expect(() => toSentQuery(query)).toThrow(RangeError);
      expect(() => toSentQuery(query)).toThrow(/400 KB.* sql tag/);
    });
  });

  it('finds the place in the query for one in the text that DuckDB gets', () => {
    const query = sql`SELECT ${-1.5}, name${'a'}, x IN ${[10, 20]} AND${3}nope`;
    const { text, indexInQuery } = toSentQuery(query);
    expect(text).toBe('SELECT (-1.5e+0), name $1, x IN (10, 20) AND 3 nope');

    const places = (part: string) => [
      query.text.slice(indexInQuery(text.indexOf(part))),
      indexInQuery(text.length),
    ];
    for (const part of ['SELECT', ', name', ', x IN', ') AND', 'nope'])
      expect(places(part)).toEqual([
        query.text.slice(query.text.indexOf(part)),
        query.text.length,
      ]);
    // Anywhere in a value is its `?`.
    for (const part of ['(-1.5e+0)', '1.5', ')', '$1', '10', '0, 20', ' 3 '])
      expect(query.text[indexInQuery(text.indexOf(part))]).toBe('?');
    expect(indexInQuery(text.indexOf('20'))).toBe(
      query.text.indexOf('?', query.text.indexOf('?, ?') + 1),
    );
  });

  it('takes 200,000 parts', () => {
    const rows = Array.from({ length: 100_000 }, (_, i) => [i, `n${i}`]);
    const sent = toSentQuery(sql`INSERT INTO t VALUES ${sqlJoin(rows)}`);

    expect(sent.params).toEqual([]);
    expect(sent.text.slice(0, 45)).toBe(
      "INSERT INTO t VALUES (0, 'n0'), (1, 'n1'), (2",
    );
  });
});
