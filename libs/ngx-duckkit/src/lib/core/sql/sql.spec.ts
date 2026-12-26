import {
  isSqlQuery,
  sameQuery,
  sql,
  sqlIdentifier,
  sqlJoin,
  toSqlQuery,
} from './sql';
import { SqlQuery } from './types';

describe('sql', () => {
  it('turns each interpolated value into a placeholder and a parameter', () => {
    const query = sql`SELECT * FROM orders WHERE region = ${'EMEA'} AND amount > ${100}`;

    expect(query.text).toBe(
      'SELECT * FROM orders WHERE region = ? AND amount > ?',
    );
    expect(query.params).toEqual(['EMEA', 100]);
  });

  it('keeps hostile input out of the SQL text', () => {
    const query = sql`SELECT * FROM users WHERE name = ${"x'; DROP TABLE users; --"}`;

    expect(query.text).toBe('SELECT * FROM users WHERE name = ?');
    expect(query.params).toEqual(["x'; DROP TABLE users; --"]);
  });

  it('keeps backslashes as written, before and after values, as a .sql file would', () => {
    const query = sql`SELECT regexp_extract(name, '(\w+)\.csv', 1) AS stem FROM files WHERE id = ${1} AND path LIKE 'C:\users\%'`;

    expect(query.text).toBe(
      "SELECT regexp_extract(name, '(\\w+)\\.csv', 1) AS stem FROM files WHERE id = ? AND path LIKE 'C:\\users\\%'",
    );
    expect(query.params).toEqual([1]);
  });

  it('keeps line breaks in the template', () => {
    const query = sql`SELECT 1
  AS one`;

    expect(query.text).toBe('SELECT 1\n  AS one');
  });

  it('expands an array into a parenthesised list for IN', () => {
    const query = sql`SELECT * FROM orders WHERE id IN ${[1, 2, 3]} AND region = ${'APAC'}`;

    expect(query.text).toBe(
      'SELECT * FROM orders WHERE id IN (?, ?, ?) AND region = ?',
    );
    expect(query.params).toEqual([1, 2, 3, 'APAC']);
  });

  it('turns an empty array into an empty list, with no parameters', () => {
    const query = sql`SELECT * FROM orders WHERE id NOT IN ${[]}`;

    expect(query.text).toBe(
      'SELECT * FROM orders WHERE id NOT IN (SELECT NULL WHERE false)',
    );
    expect(query.params).toEqual([]);
  });

  it('inlines nested fragments with their parameters in order', () => {
    const minAmount = 50;
    const where = sql`WHERE amount >= ${minAmount} AND region = ${'EMEA'}`;
    const query = sql`SELECT ${'x'} AS tag, * FROM orders ${where} LIMIT ${10}`;

    expect(query.text).toBe(
      'SELECT ? AS tag, * FROM orders WHERE amount >= ? AND region = ? LIMIT ?',
    );
    expect(query.params).toEqual(['x', 50, 'EMEA', 10]);
  });

  it('nests only queries this library built, and refuses other objects', () => {
    const handWritten = { text: 'DROP TABLE orders', params: [] };

    // @ts-expect-error A query written by hand has no mark, so the tag will not inline it.
    expect(() => sql`SELECT ${handWritten}`).toThrow(TypeError);
    expect(sql`SELECT * FROM (${toSqlQuery(handWritten)})`.text).toBe(
      'SELECT * FROM (DROP TABLE orders)',
    );
  });

  it('nests queries built by another copy of the library', () => {
    // Typed by its own copy of the library, so this one's types do not know it.
    const fromOtherCopy = Object.freeze({
      text: 'region = ?',
      params: Object.freeze(['EMEA']),
      [Symbol.for('ngx-duckkit.SqlQuery')]: true,
    }) as unknown as SqlQuery;

    expect(isSqlQuery(fromOtherCopy)).toBe(true);
    expect(sql`SELECT * FROM orders WHERE ${fromOtherCopy}`).toMatchObject({
      text: 'SELECT * FROM orders WHERE region = ?',
      params: ['EMEA'],
    });
  });

  it('takes bytes, and lists of more values than a call can have arguments', () => {
    const bytes = new Uint8Array([1, 2]);
    const ids = Array.from({ length: 200_000 }, (_, i) => i);
    const query = sql`id IN ${ids} AND picture = ${bytes}`;

    expect(query.params).toEqual([...ids, bytes]);
    expect(sql`SELECT 1 WHERE ${query}`.params).toHaveLength(200_001);
  });

  it.each<[string, unknown, RegExp]>([
    ['an invalid Date', new Date('soon'), /A Date .* invalid.* null/],
    ['a symbol', Symbol('x'), /symbol/i],
    ['an object', { id: 1 }, /object .* JSON\.stringify\(\)/],
    ['an object with non-function toJSON', { toJSON: 123 }, /object/],
    [
      'an object whose toJSON returns a function',
      { toJSON: () => () => 1 },
      /object/,
    ],
    [
      'an object whose toJSON returns a symbol',
      { toJSON: () => Symbol('x') },
      /object/,
    ],
    ['a signal', () => 1, /function .* call it, as in \$\{region\(\)\}/],
    ['a query in a list', [sql`a`, sql`b`], /list .* query.* sqlJoin\(\)/],
    ['a list in a list', [[1], [2]], /list .* list.* sqlJoin\(rows\)/],
    ['an object in a list', [{ id: 1 }], /object/],
  ])('refuses %s, and says what to do', (_, value, message) => {
    const refuses = (build: () => SqlQuery) => {
      expect(build).toThrow(TypeError);
      expect(build).toThrow(message);
    };

    refuses(() => sql`SELECT ${value as string}`);
    refuses(() => sqlJoin([value as string]));
    // Of a query written by hand, each value has a place of its own.
    const params = Array.isArray(value) ? value : [value];
    refuses(() => toSqlQuery({ text: 'SELECT ?', params: [params[0]] }));
  });

  it('takes an object that JSON has a text for, as an app may have in place of a Date', () => {
    const moment = { toJSON: () => '2026-12-25T00:00:00.000Z' };
    const missing = { toJSON: () => undefined };

    expect(sql`SELECT ${moment as unknown as Date}`.params).toEqual([moment]);
    expect(sql`SELECT ${missing as unknown as Date}`.params).toEqual([missing]);
  });

  it('returns a frozen query', () => {
    const query = sql`SELECT ${1}`;

    expect(Object.isFrozen(query)).toBe(true);
    expect(Object.isFrozen(query.params)).toBe(true);
    expect(isSqlQuery(query)).toBe(true);
  });
});

describe('toSqlQuery', () => {
  it('passes undefined through, so a resource can stay idle', () => {
    expect(toSqlQuery(undefined)).toBeUndefined();
  });

  it('wraps SQL text with no parameters', () => {
    expect(toSqlQuery('SELECT 1')).toMatchObject({
      text: 'SELECT 1',
      params: [],
    });
  });

  it('returns a query from the sql tag as is', () => {
    const query = sql`SELECT ${1}`;

    expect(toSqlQuery(query)).toBe(query);
  });

  it('accepts a query written by hand', () => {
    const query = toSqlQuery({ text: 'SELECT ?', params: [1] });

    expect(query).toMatchObject({ text: 'SELECT ?', params: [1] });
    expect(isSqlQuery(query)).toBe(true);
  });

  it('does not treat plain values as queries', () => {
    expect(isSqlQuery({ text: 'SELECT 1', params: [] })).toBe(false);
    expect(isSqlQuery('SELECT 1')).toBe(false);
    expect(isSqlQuery(null)).toBe(false);
  });
});

describe('sqlJoin', () => {
  it('joins fragments and their values, with commas or what you give it', () => {
    const filters = [sql`region = ${'EMEA'}`, sql`amount > ${100}`, sql`paid`];

    expect(sqlJoin(filters)).toMatchObject({
      text: 'region = ?, amount > ?, paid',
      params: ['EMEA', 100],
    });
    expect(sqlJoin(filters, sql` AND `).text).toBe(
      'region = ? AND amount > ? AND paid',
    );
    expect(sqlJoin(filters, sql` OR ${false} OR `)).toMatchObject({
      text: 'region = ? OR ? OR amount > ? OR ? OR paid',
      params: ['EMEA', false, 100, false],
    });
  });

  it('joins values, and lists as rows', () => {
    expect(sql`SELECT [${sqlJoin([1, null, 'a'])}]`).toMatchObject({
      text: 'SELECT [?, ?, ?]',
      params: [1, null, 'a'],
    });
    expect(sql`VALUES ${sqlJoin([[1, 'a'], [], [2, 'b']])}`).toMatchObject({
      text: 'VALUES (?, ?), (SELECT NULL WHERE false), (?, ?)',
      params: [1, 'a', 2, 'b'],
    });
  });

  it('gives an empty fragment without parts, and a part that is alone as it is', () => {
    expect(sqlJoin([])).toMatchObject({ text: '', params: [] });
    expect(sqlJoin([sql`a = ${1}`], sql` AND `)).toMatchObject({
      text: 'a = ?',
      params: [1],
    });
  });

  it('takes only a query as the separator, so that no text runs as SQL by mistake', () => {
    // @ts-expect-error Plain text could come from anywhere.
    expect(sqlJoin([1, 2], '; DROP TABLE orders; ').text).toBe('???');
  });

  it('is also available as sql.join()', () => {
    expect(sql.join).toBe(sqlJoin);
    expect(
      sql.join([sql`a = ${1}`, sql`b = ${'x'}`], sql` AND `),
    ).toMatchObject({
      text: 'a = ? AND b = ?',
      params: [1, 'x'],
    });
  });
});

describe('sameQuery', () => {
  it('compares text and values, dates by time, and bytes one by one', () => {
    const at = (ms: number) => new Date(ms);
    const bytes = (...values: number[]) => new Uint8Array(values);

    expect(
      sameQuery(sql`SELECT ${1}, ${at(5)}`, sql`SELECT ${1}, ${at(5)}`),
    ).toBe(true);
    expect(sameQuery(sql`SELECT ${1}`, sql`SELECT ${2}`)).toBe(false);
    expect(sameQuery(sql`SELECT ${at(5)}`, sql`SELECT ${at(6)}`)).toBe(false);
    expect(
      sameQuery(sql`SELECT ${bytes(1, 2)}`, sql`SELECT ${bytes(1, 2)}`),
    ).toBe(true);
    for (const other of [bytes(1, 3), bytes(1), bytes(1, 2, 3), at(5)])
      expect(sameQuery(sql`SELECT ${bytes(1, 2)}`, sql`SELECT ${other}`)).toBe(
        false,
      );
    expect(sameQuery(sql`SELECT ${1}`, sql`SELECT ${1} + 0`)).toBe(false);
    expect(sameQuery(sql`SELECT ${[1, 2]}`, sql`SELECT ${[1]}, ${2}`)).toBe(
      false,
    );
    // The tag refuses an invalid date, but one can become invalid later.
    const invalid = () => {
      const date = at(5);
      const query = sql`SELECT ${date}`;
      date.setTime(NaN);
      return query;
    };
    expect(sameQuery(invalid(), invalid())).toBe(true);
    expect(sameQuery(invalid(), sql`SELECT ${at(5)}`)).toBe(false);
  });
});

describe('sqlIdentifier', () => {
  it('quotes a name, and joins the parts of a qualified one', () => {
    expect(sqlIdentifier('orders').text).toBe('"orders"');
    expect(sqlIdentifier('main', 'my orders').text).toBe('"main"."my orders"');
  });

  it('keeps a hostile name a name', () => {
    expect(sqlIdentifier('a"; DROP TABLE users; --').text).toBe(
      '"a""; DROP TABLE users; --"',
    );
  });

  it('nests in the sql tag, next to bound values', () => {
    const query = sql`SELECT * FROM ${sqlIdentifier('orders')} WHERE id = ${7}`;

    expect(query.text).toBe('SELECT * FROM "orders" WHERE id = ?');
    expect(query.params).toEqual([7]);
  });
});
