import {
  callableStandardSchema,
  plainStandardSchema,
} from '../../../testing/schemas';
import { DuckkitError } from '../errors/errors';
import { SqlRow } from '../rows/types';
import { sql } from '../sql/sql';
import { SqlRowValidationError } from './errors';
import { isParser, isStandardSchema, parseRows } from './schema';
import { StandardSchemaV1Result } from './types';

const rows: SqlRow[] = [{ n: 1 }, { n: 2 }, { n: 3 }];

/** Accepts rows whose `n` is below `max`, and doubles it. */
const doubled =
  (max: number) =>
  (value: unknown): StandardSchemaV1Result<number> => {
    const n = (value as SqlRow)['n'] as number;
    return n < max
      ? { value: n * 2 }
      : { issues: [{ message: `Must be below ${max}`, path: ['n'] }] };
  };

describe('parseRows', () => {
  it('maps each row with a function', () => {
    expect(parseRows(rows, (row) => row['n'])).toEqual([1, 2, 3]);
  });

  it('calls a parse method as a method, so it keeps this', () => {
    const schema = {
      factor: 10,
      parse(row: SqlRow) {
        return (row['n'] as number) * this.factor;
      },
    };

    expect(parseRows(rows, schema)).toEqual([10, 20, 30]);
  });

  it('validates with a Standard Schema, and returns the values at once when it is synchronous', () => {
    const values = parseRows(rows, plainStandardSchema(doubled(10)));

    expect(values).toEqual([2, 4, 6]);
  });

  it('returns a promise when the Standard Schema validates asynchronously', async () => {
    const check = doubled(10);
    const values = parseRows(
      rows,
      plainStandardSchema(async (value) => check(value)),
    );

    expect(values).toBeInstanceOf(Promise);
    expect(await values).toEqual([2, 4, 6]);
  });

  it('throws a SqlRowValidationError for the first row that fails', () => {
    let error: unknown;
    try {
      parseRows(rows, plainStandardSchema(doubled(2)));
    } catch (thrown) {
      error = thrown;
    }

    expect(error).toBeInstanceOf(SqlRowValidationError);
    expect(error).toMatchObject({
      name: 'SqlRowValidationError',
      code: 'row-invalid',
      index: 1,
      issues: [{ message: 'Must be below 2', path: ['n'] }],
      message: 'rows[1] does not match the schema: n: Must be below 2',
    });
  });

  it('stops checking rows at the first one a synchronous schema rejects', () => {
    const validate = vi.fn(doubled(2));

    expect(() => parseRows(rows, plainStandardSchema(validate))).toThrow(
      SqlRowValidationError,
    );
    expect(validate).toHaveBeenCalledTimes(2);
  });

  it('keeps the values of rows checked before the first async check', async () => {
    let calls = 0;
    const check = doubled(10);
    // Synchronous for the first row, asynchronous after it.
    const schema = plainStandardSchema((value) =>
      calls++ === 0 ? check(value) : Promise.resolve(check(value)),
    );

    expect(await parseRows(rows, schema)).toEqual([2, 4, 6]);
  });

  it('rejects with a SqlRowValidationError when an async check fails', async () => {
    const check = doubled(3);
    const values = parseRows(
      rows,
      plainStandardSchema(async (value) => check(value)),
    );

    await expect(values).rejects.toMatchObject({
      name: 'SqlRowValidationError',
      index: 2,
    });
  });

  it('names the query in the error when it gets it, also after an async check', async () => {
    const query = sql`SELECT n FROM numbers`;
    const check = doubled(1);
    const thrown = (parse: () => unknown) =>
      Promise.resolve()
        .then(parse)
        .catch((error: unknown) => error);

    const errors = [
      await thrown(() => parseRows(rows, plainStandardSchema(check), query)),
      await thrown(() =>
        parseRows(
          rows,
          plainStandardSchema(async (value) => check(value)),
          query,
        ),
      ),
    ];
    for (const error of errors) {
      expect(error).toBeInstanceOf(SqlRowValidationError);
      expect((error as SqlRowValidationError).query).toBe(query);
    }
    expect(
      await thrown(() => parseRows(rows, plainStandardSchema(check))),
    ).toHaveProperty('query', undefined);
  });

  it('lists every issue of the row, with key and symbol path segments', () => {
    const schema = plainStandardSchema(() => ({
      issues: [
        { message: 'Required', path: [{ key: 'buyer' }, 'email'] },
        { message: 'Unknown key', path: [Symbol('extra')] },
        { message: 'Not an order' },
      ],
    }));

    expect(() => parseRows([{}], schema)).toThrow(
      'rows[0] does not match the schema: buyer.email: Required; Symbol(extra): Unknown key; Not an order',
    );
  });

  it('uses the Standard Schema of a schema that also has parse', () => {
    const schema = {
      ...plainStandardSchema(doubled(10)),
      parse: () => {
        throw new Error('parse should not be called');
      },
    };

    expect(parseRows(rows, schema)).toEqual([2, 4, 6]);
  });

  it('uses the Standard Schema of a schema that is a function', () => {
    const schema = callableStandardSchema(doubled(10));

    expect(parseRows(rows, schema)).toEqual([2, 4, 6]);
  });
});

describe("parseRows with validate: 'first'", () => {
  const first = { validate: 'first' } as const;
  const same = (row: unknown) => ({ value: { ...(row as SqlRow) } });
  const thrown = (row: SqlRow, parse: (row: SqlRow) => unknown): unknown => {
    try {
      parseRows([row, row], parse, undefined, first);
    } catch (error) {
      return error;
    }
    return expect.unreachable('It did not throw.');
  };

  it('checks the first row, and passes on all of them as they are', () => {
    const validate = vi.fn(same);
    const values = parseRows(
      rows,
      plainStandardSchema(validate),
      undefined,
      first,
    ) as SqlRow[];

    expect(validate).toHaveBeenCalledTimes(1);
    expect(values).toEqual(rows);
    // Also the first, so that all of them are alike.
    values.forEach((value, i) => expect(value).toBe(rows[i]));
  });

  it('checks all of them unless it is asked not to', () => {
    for (const options of [undefined, {}, { validate: 'all' } as const]) {
      const validate = vi.fn(same);
      parseRows(rows, plainStandardSchema(validate), undefined, options);
      expect(validate).toHaveBeenCalledTimes(3);
    }
  });

  it('does not call the parser when there are no rows', () => {
    const parse = vi.fn();
    expect(parseRows([], parse, undefined, first)).toEqual([]);
    expect(parse).not.toHaveBeenCalled();
  });

  it('takes a function and an object with a parse method', () => {
    const schema = {
      kept: ['n'],
      parse(row: SqlRow) {
        return Object.fromEntries(this.kept.map((name) => [name, row[name]]));
      },
    };
    expect(parseRows(rows, (row) => row, undefined, first)).toEqual(rows);
    expect(parseRows(rows, schema, undefined, first)).toEqual(rows);
  });

  it('refuses a wrong first row as without it, and does not see one after it', () => {
    const query = sql`SELECT n FROM numbers`;
    const below = (max: number) =>
      plainStandardSchema((row) => {
        const result = doubled(max)(row);
        return result.issues ? result : same(row);
      });

    expect(() => parseRows(rows, below(1), query, first)).toThrow(
      expect.objectContaining({ code: 'row-invalid', index: 0, query }),
    );
    expect(parseRows(rows, below(2), query, first)).toEqual(rows);
  });

  it('waits for an async check of the first row', async () => {
    const validate = vi.fn(async (row: unknown) => same(row));
    await expect(
      parseRows(rows, plainStandardSchema(validate), undefined, first),
    ).resolves.toEqual(rows);
    expect(validate).toHaveBeenCalledTimes(1);

    const check = doubled(10);
    await expect(
      parseRows(
        rows,
        plainStandardSchema(async (row) => check(row)),
        undefined,
        first,
      ),
    ).rejects.toMatchObject({ code: 'row-changed' });
  });

  it('takes any row that comes back with the same content', () => {
    const row = {
      ...{ text: 'duck', none: null, nan: NaN, zero: -0, big: 2n ** 60n },
      ...{ list: [1, [null, { a: 1 }]], struct: { a: { b: 2 } }, empty: {} },
      blob: new Uint8Array([1, 2]),
    };
    // In another order, and with new objects inside.
    const again = (it: SqlRow) => ({
      ...Object.fromEntries(Object.entries(it).reverse()),
      list: [1, [null, { a: 1 }]],
      struct: { a: { b: 2 } },
    });
    expect(parseRows([row], again, undefined, first)).toEqual([row]);

    // A column may have any name.
    const odd = Object.fromEntries([['__proto__', 1]]);
    const copy = (it: SqlRow) => Object.fromEntries(Object.entries(it));
    expect(parseRows([odd], copy, undefined, first)[0 as never]).toBe(odd);

    // Equal Dates (including invalid Dates) and copied Uint8Arrays pass.
    const dated = {
      at: new Date(1000),
      bad: new Date(NaN),
      blob: new Uint8Array([1, 2]),
    };
    const cloneDated = (it: SqlRow) => ({
      at: new Date((it['at'] as Date).getTime()),
      bad: new Date(NaN),
      blob: new Uint8Array(it['blob'] as Uint8Array),
    });
    expect(parseRows([dated], cloneDated, undefined, first)).toEqual([dated]);
  });

  class Duck {
    readonly n = 1;
  }

  it.each<[string, SqlRow, (row: SqlRow) => unknown, string | undefined]>([
    [
      'a value',
      { d: 0, n: 1 },
      (row) => ({ ...row, d: new Date(row['d'] as number) }),
      '"d"',
    ],
    [
      'a Date with another time',
      { d: new Date(1000) },
      () => ({ d: new Date(2000) }),
      '"d"',
    ],
    [
      'a Date mutated in place',
      { d: new Date(1000) },
      (row) => {
        (row['d'] as Date).setTime(2000);
        return row;
      },
      '"d"',
    ],
    [
      'a Set with other items',
      { s: new Set([1]) },
      () => ({ s: new Set([2]) }),
      '"s"',
    ],
    [
      'a Map with other entries',
      { m: new Map([['a', 1]]) },
      () => ({ m: new Map([['b', 2]]) }),
      '"m"',
    ],
    ['a different RegExp', { r: /a/ }, () => ({ r: /b/ }), '"r"'],
    [
      'a sparse array turned into undefined',
      { list: Array(1) },
      () => ({ list: [undefined] }),
      '"list"',
    ],
    ['a key less', { n: 1, extra: 2 }, () => ({ n: 1 }), '"extra"'],
    ['a key more', { n: 1 }, (row) => ({ ...row, m: 0 }), '"m"'],
    [
      'an undefined key in place of another',
      { a: 1, b: null },
      () => ({ a: 1, c: undefined }),
      '"b", "c"',
    ],
    ['a key named __proto__', { n: 1 }, () => ({ __proto__: null }), undefined],
    [
      'a value inside',
      { list: [{ a: 1 }], n: 1 },
      () => ({ list: [{ a: '1' }], n: 1 }),
      '"list"',
    ],
    ['a longer list', { list: [1] }, () => ({ list: [1, 2] }), '"list"'],
    [
      'the row that it got',
      { n: 1 },
      (row) => Object.assign(row, { n: 2 }),
      '"n"',
    ],
    [
      'a list that it got',
      { list: [{ a: 1 }] },
      (row) => {
        (row['list'] as SqlRow[])[0]['a'] = 2;
        return row;
      },
      '"list"',
    ],
    ['one value of it', { n: 1 }, (row) => row['n'], undefined],
    ['nothing', { n: 1 }, () => undefined, undefined],
    ['null', { n: 1 }, () => null, undefined],
    // Only the first would have its methods.
    ['an object of a class', { n: 1 }, () => new Duck(), undefined],
  ])('refuses a changed row: %s', (_, row, parse, names) => {
    const before = structuredClone(row);
    const error = thrown(row, parse) as Error;

    expect(error).toBeInstanceOf(DuckkitError);
    expect(error).toMatchObject({ code: 'row-changed' });
    expect(error.message).toContain("Use validate: 'all'");
    expect(error.message).toContain(
      names
        ? `changed, added or left out ${names},`
        : 'returned something else than the row,',
    );
    expect(row).toEqual(before);
  });

  it.each<[string, Uint8Array]>([
    ['other bytes', new Uint8Array([1, 3])],
    ['another length', new Uint8Array([1])],
  ])('refuses a changed Uint8Array with %s', (_, replacement) => {
    const row = { blob: new Uint8Array([1, 2]) };
    const error = thrown(row, () => ({ blob: replacement })) as Error;
    expect(error).toBeInstanceOf(DuckkitError);
    expect(error).toMatchObject({ code: 'row-changed' });
    expect(error.message).toContain('changed, added or left out "blob",');
    expect([...row.blob]).toEqual([1, 2]);
  });
});

describe('isStandardSchema', () => {
  it('accepts objects and functions with ~standard.validate', () => {
    expect(isStandardSchema(plainStandardSchema(doubled(1)))).toBe(true);
    expect(isStandardSchema(callableStandardSchema(doubled(1)))).toBe(true);
  });

  it('rejects anything else', () => {
    for (const value of [
      undefined,
      null,
      'text',
      () => 1,
      { parse: () => 1 },
      { '~standard': {} },
    ]) {
      expect(isStandardSchema(value)).toBe(false);
    }
  });
});

describe('isParser', () => {
  it('accepts a function, a Standard Schema, and an object with a parse method', () => {
    for (const parser of [
      () => 1,
      { parse: () => 1 },
      plainStandardSchema(doubled(1)),
      callableStandardSchema(doubled(1)),
    ]) {
      expect(isParser(parser)).toBe(true);
    }
  });

  it('rejects options, and nothing', () => {
    for (const options of [
      undefined,
      {},
      { signal: new AbortController().signal, changes: ['orders'] },
      { defaultValue: [], parse: undefined },
    ]) {
      expect(isParser(options)).toBe(false);
    }
  });
});
