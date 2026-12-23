import {
  BlockingConnection,
  duckdbDistFiles,
  startBlockingDuckDB,
} from '../../../testing/node-duckdb';
import { TimeUnit, Type } from 'apache-arrow';
import {
  ARROW_PLAIN_TYPE_ID,
  ARROW_TIME_UNIT,
  ARROW_TYPE_ID,
} from './constants';
import { SqlResultError } from './errors';
import { tableToColumns, tableToRows } from './rows';
import { SqlColumnType, SqlRow } from './types';

// Runs real DuckDB, so the conversions are checked against the Arrow tables it really returns.
describe('tableToRows', () => {
  let connection: BlockingConnection;
  const rows = (text: string, bigint?: 'number' | 'bigint'): SqlRow[] =>
    tableToRows(connection.query(text), bigint);
  const thrown = (text: string): unknown => {
    try {
      rows(text);
    } catch (error) {
      return error;
    }
    throw new Error(`Expected ${text} to throw`);
  };

  beforeAll(async () => {
    connection = (await startBlockingDuckDB()).connect();
  });

  it('returns one plain object per row', () => {
    expect(
      rows(`SELECT * FROM (VALUES (1, 'a'), (2, 'b')) t(id, name)`),
    ).toEqual([
      { id: 1, name: 'a' },
      { id: 2, name: 'b' },
    ]);
  });

  it('keeps numbers, strings, booleans and NULL as they are', () => {
    expect(
      rows(`SELECT 1 AS i, 1.5::DOUBLE AS d, 'x' AS s, true AS b, NULL AS n`),
    ).toEqual([{ i: 1, d: 1.5, s: 'x', b: true, n: null }]);
  });

  it('returns 64-bit integers, count(*) included, as numbers by default', () => {
    expect(
      rows(
        `SELECT 42::BIGINT AS big, count(*) AS c, 7::UBIGINT AS ub FROM range(3)`,
      ),
    ).toEqual([{ big: 42, c: 3, ub: 7 }]);
  });

  it('refuses an integer a number cannot hold exactly, rather than round it', () => {
    expect(
      rows(
        `SELECT 9007199254740991::BIGINT AS a, -9007199254740991::HUGEINT AS b`,
      ),
    ).toEqual([{ a: 9007199254740991, b: -9007199254740991 }]);

    for (const value of [
      '9007199254740993::BIGINT',
      '-9007199254740993::HUGEINT',
      '[9007199254740993::BIGINT]',
    ])
      expect(thrown(`SELECT 1 AS n, ${value} AS id`)).toMatchObject({
        code: 'unsupported-type',
        columns: ['id'],
        message: expect.stringMatching(
          /"id" holds -?9007199254740993.*VARCHAR/,
        ),
      });
  });

  it('returns 64-bit integers as exact bigints in bigint mode', () => {
    const [row] = rows(
      `SELECT 9007199254740993::BIGINT AS huge, 42::HUGEINT AS hi, -5::BIGINT AS neg`,
      'bigint',
    );

    expect(row).toEqual({ huge: 9007199254740993n, hi: 42n, neg: -5n });
  });

  it('scales decimals, which Arrow stores unscaled', () => {
    const [row] = rows(
      `SELECT 12.34 AS a, -12.34 AS b, 0.001::DECIMAL(18,3) AS c, -0.05 AS d, sum(x) AS e
       FROM (VALUES (1.25::DECIMAL(38,2)), (2.50::DECIMAL(38,2))) t(x)`,
    );

    expect(row).toEqual({ a: 12.34, b: -12.34, c: 0.001, d: -0.05, e: 3.75 });
  });

  it('returns dates and timestamps as epoch milliseconds', () => {
    const [row] = rows(
      `SELECT DATE '2024-01-02' AS d, TIMESTAMP '2024-01-02 03:04:05.123' AS ts`,
    );

    expect(row).toEqual({
      d: Date.UTC(2024, 0, 2),
      ts: Date.UTC(2024, 0, 2, 3, 4, 5, 123),
    });
  });

  it('returns times of day as milliseconds since midnight, like dates', () => {
    const [row] = rows(
      `SELECT TIME '12:34:56.123456' AS t, TIME_NS '00:00:01.5' AS ns, [TIME '00:00:02'] AS list`,
      'bigint',
    );

    expect(row).toEqual({ t: 45_296_123.456, ns: 1500, list: [2000] });
  });

  it('keeps BLOB values as bytes', () => {
    const [row] = rows(`SELECT 'ab'::BLOB AS b`);

    expect(row['b']).toEqual(new Uint8Array([97, 98]));
  });

  it('refuses INTERVAL values, which Arrow decodes wrongly, naming the column and a way around it', () => {
    const error = thrown(`SELECT INTERVAL 3 DAY AS i`);
    expect(error).toBeInstanceOf(SqlResultError);
    expect(error).toMatchObject({
      code: 'unsupported-type',
      columns: ['i'],
      query: undefined,
      message: expect.stringMatching(/Column "i" holds INTERVAL .*epoch/),
    });
    // Inside a list or struct, the column is the one that holds it.
    expect(thrown(`SELECT 1 AS n, [INTERVAL 1 DAY] AS l`)).toMatchObject({
      columns: ['l'],
    });
    expect(
      rows(`SELECT epoch(INTERVAL 3 DAY) AS s, NULL::INTERVAL AS i`),
    ).toEqual([{ s: 259_200, i: null }]);
  });

  it('refuses two columns with the same name, which one row object cannot hold, and names them', () => {
    const join = `SELECT * FROM (SELECT 1 AS id, 'x' AS name) a JOIN (SELECT 1 AS id, 2 AS other, 'y' AS name) b ON a.id = b.id`;

    const error = thrown(join);
    expect(error).toBeInstanceOf(SqlResultError);
    expect(error).toMatchObject({
      code: 'duplicate-columns',
      columns: ['id', 'name'],
      message: expect.stringMatching(/"id", "name".*AS/),
    });
    // Even with no rows, so a query does not start failing once data arrives.
    expect(() => rows(`${join} WHERE false`)).toThrow(/"id", "name"/);
    // Names that differ only in case are different keys, so both are kept.
    expect(rows(`SELECT 1 AS x, 2 AS X`)).toEqual([{ x: 1, X: 2 }]);
  });

  it('turns nested lists, structs and maps into arrays and objects, converting their values', () => {
    const [row] = rows(
      `SELECT [1, 2, NULL] AS list,
              [1.5, 2.25]::DECIMAL(5,2)[] AS decimals,
              {'name': 'duck', 'tags': ['a', 'b'], 'price': 9.99, 'count': 3::BIGINT} AS struct,
              [{'id': 1::BIGINT}, {'id': 2::BIGINT}] AS list_of_structs,
              MAP {'x': 1.5::DECIMAL(3,1)} AS map`,
    );

    expect(row).toEqual({
      list: [1, 2, null],
      decimals: [1.5, 2.25],
      struct: { name: 'duck', tags: ['a', 'b'], price: 9.99, count: 3 },
      list_of_structs: [{ id: 1 }, { id: 2 }],
      map: { x: 1.5 },
    });
  });

  it('converts the keys of a map like its values, and keeps 64-bit ones exact', () => {
    expect(
      rows(
        `SELECT MAP {1.5::DECIMAL(3,1): 1, -0.5::DECIMAL(3,1): 2} AS decimals,
                MAP {TIME '00:00:01': 1} AS times,
                MAP {9007199254740993::BIGINT: 1} AS bigints`,
      ),
    ).toEqual([
      {
        decimals: { '1.5': 1, '-0.5': 2 },
        times: { '1000': 1 },
        bigints: { '9007199254740993': 1 },
      },
    ]);
  });

  it('reads a UNION of plain members, and refuses one whose members need converting', () => {
    expect(
      rows(
        `SELECT 5::BIGINT::UNION(n BIGINT, s VARCHAR) AS u UNION ALL SELECT 'duck'::UNION(n BIGINT, s VARCHAR)`,
      ),
    ).toEqual([{ u: 5 }, { u: 'duck' }]);

    // Read as it comes, this would be 150.
    expect(
      thrown(`SELECT union_value(price := 1.5::DECIMAL(4,2)) AS u`),
    ).toMatchObject({
      code: 'unsupported-type',
      columns: ['u'],
      message: expect.stringMatching(/Column "u" holds UNION .*union_extract/),
    });
  });

  it('names the column of a value Arrow cannot read, such as an infinite date', () => {
    for (const type of ['DATE', 'TIMESTAMP_S'])
      expect(thrown(`SELECT 1 AS n, 'infinity'::${type} AS t`)).toMatchObject({
        code: 'unsupported-type',
        columns: ['t'],
      });
    expect(
      rows(
        `SELECT DATE '1900-01-01' < DATE '2024-01-01' AS b, union_value(d := DATE '1970-01-02') AS u`,
      ),
    ).toEqual([{ b: true, u: 86_400_000 }]);

    const error = thrown(`SELECT 1 AS n, 'infinity'::TIMESTAMP AS t`);
    expect(error).toBeInstanceOf(SqlResultError);
    expect(error).toMatchObject({
      code: 'unsupported-type',
      columns: ['t'],
      cause: expect.any(Error),
    });
  });

  it('refuses an infinite TIMESTAMP_NS, which Arrow reads as a date in 2262', () => {
    for (const value of ['infinity', '-infinity'])
      expect(thrown(`SELECT [TIMESTAMP_NS '${value}'] AS t`)).toMatchObject({
        code: 'unsupported-type',
        columns: ['t'],
      });

    expect(rows(`SELECT TIMESTAMP_NS '2262-04-11 23:47:16.85' AS t`)).toEqual([
      { t: Date.UTC(2262, 3, 11, 23, 47, 16, 850) },
    ]);
  });

  it('refuses a struct with unnamed fields, as one object cannot hold them all', () => {
    const text = `SELECT [(1, 2)] AS pair`;
    if (duckdbDistFiles().includes('duckdb-base.wasm')) {
      // DuckDB 2 names them.
      expect(rows(text)).toEqual([{ pair: [{ element1: 1, element2: 2 }] }]);
    } else {
      expect(thrown(text)).toMatchObject({
        code: 'unsupported-type',
        columns: ['pair'],
        message: expect.stringMatching(/Column "pair" .*struct_pack/),
      });
    }
    expect(rows(`SELECT NULL::STRUCT(a INTEGER) AS s`)).toEqual([{ s: null }]);
  });

  it('keeps the sign of small and wide decimals', () => {
    expect(
      rows(
        `SELECT (-0.05)::DECIMAL(4,2) AS a, (-12345.67)::DECIMAL(9,2) AS b, (-0.05)::DECIMAL(18,2) AS c, (-5)::DECIMAL(38,0) AS d, (-7)::HUGEINT AS e`,
      ),
    ).toEqual([{ a: -0.05, b: -12345.67, c: -0.05, d: -5, e: -7 }]);
  });

  it('keeps NULLs and empty values inside nested values', () => {
    expect(
      rows(
        `SELECT [NULL, 1.5] AS list, [[1.5], []] AS lists, [{'a': 1.5}, NULL] AS structs, MAP {'k': NULL} AS map, MAP() AS empty, NULL::INTEGER[] AS nothing`,
      ),
    ).toEqual([
      {
        list: [null, 1.5],
        lists: [[1.5], []],
        structs: [{ a: 1.5 }, null],
        map: { k: null },
        empty: {},
        nothing: null,
      },
    ]);
  });

  it('reads results that DuckDB returns in more than one batch', () => {
    const result = rows(
      `SELECT i, CASE WHEN i % 3 = 0 THEN NULL ELSE (i / 4)::DECIMAL(9,2) END AS d, (CASE WHEN i % 2 = 0 THEN 'even' ELSE 'odd' END)::ENUM('even', 'odd') AS e, [i] AS l FROM range(5000) t(i) ORDER BY i`,
    );

    expect(result).toHaveLength(5000);
    for (const i of [0, 2047, 2048, 4999])
      expect(result[i]).toEqual({
        i,
        d: i % 3 === 0 ? null : i / 4,
        e: i % 2 === 0 ? 'even' : 'odd',
        l: [i],
      });
  });

  it('keeps a column, struct field or map key named __proto__ as an ordinary property', () => {
    const [row] = rows(
      `SELECT 1 AS "__proto__", {'__proto__': 2} AS struct, MAP {'__proto__': 3} AS map`,
    );

    // `=` would set the prototype instead, or ignore a value that is not an object.
    expect(JSON.stringify(row)).toBe(
      '{"__proto__":1,"struct":{"__proto__":2},"map":{"__proto__":3}}',
    );
    expect(Object.getPrototypeOf(row)).toBe(Object.prototype);
  });

  it('returns ENUM values as strings', () => {
    expect(rows(`SELECT 'b'::ENUM('a', 'b') AS e`)).toEqual([{ e: 'b' }]);
  });

  it('returns no rows for an empty result', () => {
    expect(rows(`SELECT 1 AS a WHERE false`)).toEqual([]);
  });

  it('produces rows that JSON can serialise, as NgRx state needs', () => {
    const result = rows(
      `SELECT count(*) AS c, 1.5 AS d, [1::BIGINT] AS l FROM range(2)`,
    );

    expect(JSON.parse(JSON.stringify(result))).toEqual([
      { c: 2, d: 1.5, l: [1] },
    ]);
  });
});

describe('tableToColumns', () => {
  let connection: BlockingConnection;
  beforeAll(async () => {
    connection = (await startBlockingDuckDB()).connect();
  });

  /** The type in `'number'` and in `'bigint'` mode, where they differ, and what values are. */
  const types: [value: string, type: SqlColumnType, bigint?: SqlColumnType][] =
    [
      ['1::TINYINT', 'number'],
      ['1::UINTEGER', 'number'],
      ['1::BIGINT', 'number', 'bigint'],
      ['1::UBIGINT', 'number', 'bigint'],
      ['1::HUGEINT', 'number', 'bigint'],
      ['1::UHUGEINT', 'number', 'bigint'],
      ['1.5::FLOAT', 'number'],
      ['1.5::DOUBLE', 'number'],
      ['1.5::DECIMAL(9, 2)', 'number'],
      ['1::DECIMAL(9, 0)', 'number', 'bigint'],
      [`'x'`, 'string'],
      ['uuid()', 'string'],
      [`'a'::ENUM('a', 'b')`, 'string'],
      ['true', 'boolean'],
      [`DATE '2024-01-02'`, 'date'],
      [`TIMESTAMP '2024-01-02 03:04:05'`, 'timestamp'],
      [`TIMESTAMP_S '2024-01-02 03:04:05'`, 'timestamp'],
      [`TIMESTAMP_NS '2024-01-02 03:04:05'`, 'timestamp'],
      [`TIMESTAMPTZ '2024-01-02 03:04:05+00'`, 'timestamptz'],
      [`TIME '03:04:05'`, 'time'],
      [`TIME_NS '03:04:05'`, 'time'],
      [`TIMETZ '03:04:05+00'`, 'time'],
      ['[1]', 'list'],
      ['[1, 2]::INTEGER[2]', 'list'],
      [`{'a': 1}`, 'struct'],
      [`MAP {'a': 1}`, 'map'],
      [`'ab'::BLOB`, 'blob'],
      [`'101'::BIT`, 'blob'],
      ['1::UNION(n INTEGER, s VARCHAR)', 'other'],
      ['NULL::INTERVAL', 'other'],
    ];

  /** What `typeof` gives, or the class. */
  const KINDS: Partial<Record<SqlColumnType, string>> = {
    date: 'number',
    timestamp: 'number',
    timestamptz: 'number',
    time: 'number',
    list: 'Array',
    struct: 'Object',
    map: 'Object',
    blob: 'Uint8Array',
  };

  it.each(types)('names %s as %s', (value, type, big = type) => {
    for (const [mode, expected] of [
      ['number', type],
      ['bigint', big],
    ] as const) {
      const table = connection.query(`SELECT ${value} AS v`);
      const columns = [{ name: 'v', type: expected }];
      expect(tableToColumns(table, mode)).toEqual(columns);
      const empty = connection.query(`SELECT ${value} AS v WHERE false`);
      expect(tableToColumns(empty, mode)).toEqual(columns);

      // It is what tableToRows() returns.
      if (expected === 'other') continue;
      const { v } = tableToRows(table, mode)[0];
      const kind = typeof v === 'object' ? v?.constructor.name : typeof v;
      expect(kind).toBe(KINDS[expected] ?? expected);
    }
  });

  it('gives numbers for 64-bit integers by default, as tableToRows() does', () => {
    expect(tableToColumns(connection.query('SELECT 1::BIGINT AS n'))).toEqual([
      { name: 'n', type: 'number' },
    ]);
  });

  it('keeps the order of the columns, also of names like numbers', () => {
    const table = connection.query(`SELECT 1 AS b, 'x' AS "1", true AS a`);
    expect(tableToColumns(table).map(({ name }) => name)).toEqual([
      'b',
      '1',
      'a',
    ]);
  });
});

// apache-arrow comes with DuckDB-WASM, so the test can import it while the library does not.
describe('ARROW_TYPE_ID', () => {
  it('matches the Type enum of apache-arrow', () => {
    expect(ARROW_TYPE_ID).toEqual({
      DECIMAL: Type.Decimal,
      DATE: Type.Date,
      TIME: Type.Time,
      TIMESTAMP: Type.Timestamp,
      INTERVAL: Type.Interval,
      LIST: Type.List,
      STRUCT: Type.Struct,
      UNION: Type.Union,
      FIXED_SIZE_LIST: Type.FixedSizeList,
      MAP: Type.Map,
    });
  });
});

describe('ARROW_PLAIN_TYPE_ID', () => {
  it('matches the Type enum of apache-arrow', () => {
    expect(ARROW_PLAIN_TYPE_ID).toEqual({
      DICTIONARY: Type.Dictionary,
      INT: Type.Int,
      FLOAT: Type.Float,
      BINARY: Type.Binary,
      UTF8: Type.Utf8,
      BOOL: Type.Bool,
    });
  });
});

describe('ARROW_TIME_UNIT', () => {
  it('matches the TimeUnit enum of apache-arrow', () => {
    expect(ARROW_TIME_UNIT).toEqual({
      SECOND: TimeUnit.SECOND,
      MILLISECOND: TimeUnit.MILLISECOND,
      MICROSECOND: TimeUnit.MICROSECOND,
      NANOSECOND: TimeUnit.NANOSECOND,
    });
  });
});
