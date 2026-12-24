import {
  callableStandardSchema,
  plainStandardSchema,
} from '../../../testing/schemas';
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
