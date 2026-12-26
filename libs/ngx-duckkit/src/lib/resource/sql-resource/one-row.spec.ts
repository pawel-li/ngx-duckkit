import {
  ApplicationRef,
  Injector,
  PLATFORM_ID,
  ResourceRef,
  resource,
  signal,
} from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { nodeDuckDB, startBlockingDuckDB } from '../../../testing/node-duckdb';
import {
  callableStandardSchema,
  plainStandardSchema,
} from '../../../testing/schemas';
import { SqlResultError } from '../../core/rows/errors';
import { SqlRow } from '../../core/rows/types';
import { SqlRowValidationError } from '../../core/schema/errors';
import { StandardSchemaV1Result } from '../../core/schema/types';
import { sql } from '../../core/sql/sql';
import { DuckDB, provideDuckDB } from '../../database/duckdb/duckdb';
import { SqlQueryError } from '../../database/errors/errors';
import { sqlResource } from './sql-resource';
import { SqlResourceQuery, SqlResourceRef } from './types';

// The tests start a real DuckDB, which takes seconds on a busy machine.
vi.setConfig({ testTimeout: 30_000 });

interface Duck {
  id: number;
  name: string;
}

const NO_DUCK: Duck = { id: 0, name: 'none' };

/** Waits until every resource has finished loading. */
const settle = () => TestBed.inject(ApplicationRef).whenStable();
const create = <T>(factory: () => T): T =>
  TestBed.runInInjectionContext(factory);

/** A schema that takes only Teal, and gives its label. */
const teal = vi.fn((row: unknown): StandardSchemaV1Result<string> => {
  const { name } = row as Duck;
  return name === 'Teal'
    ? { value: `Duck: ${name}` }
    : { issues: [{ message: 'Not Teal', path: ['name'] }] };
});

describe('one row or one value', () => {
  let blocking: Awaited<ReturnType<typeof startBlockingDuckDB>>;

  beforeAll(async () => {
    blocking = await startBlockingDuckDB();
  });

  beforeEach(() => {
    teal.mockClear();
    blocking.connect().query(`
      CREATE OR REPLACE TABLE ducks AS SELECT * FROM (VALUES
        (1, 'Mallard', 12.5), (2, 'Teal', NULL), (3, 'Mandarin', 30)
      ) t(id, name, price)`);
  });

  function setup(...providers: { provide: unknown; useValue: unknown }[]) {
    const engine = nodeDuckDB(blocking);
    TestBed.configureTestingModule({
      providers: [
        provideDuckDB({ instantiate: async () => engine.db }),
        ...providers,
      ],
    });
    return engine.calls;
  }

  describe('sqlResource.first()', () => {
    it('gives the first row, and sends the SQL as it is', async () => {
      const calls = setup();
      const duck = create(() =>
        sqlResource.first<Duck>(sql`SELECT id, name FROM ducks ORDER BY id`),
      );
      expect(duck.value()).toBeUndefined();
      await settle();

      expectTypeOf(duck).toEqualTypeOf<SqlResourceRef<Duck | undefined>>();
      expect(duck.value()).toEqual({ id: 1, name: 'Mallard' });
      expect(calls.queries).toContain('SELECT id, name FROM ducks ORDER BY id');
    });

    it('gives undefined, or the default value, when there is no row', async () => {
      setup();
      const id = signal(9);
      const [duck, orNone, label] = create(() => [
        sqlResource.first<Duck>(
          ({ sql }) => sql`SELECT id, name FROM ducks WHERE id = ${id()}`,
        ),
        sqlResource.first<Duck>(
          ({ sql }) => sql`SELECT id, name FROM ducks WHERE id = ${id()}`,
          { defaultValue: NO_DUCK },
        ),
        sqlResource.first(
          ({ sql }) => sql`SELECT id, name FROM ducks WHERE id = ${id()}`,
          (row) => String(row['name']),
          { defaultValue: 'nobody' },
        ),
      ]);
      await settle();

      expectTypeOf(orNone).toEqualTypeOf<SqlResourceRef<Duck>>();
      expectTypeOf(label).toEqualTypeOf<SqlResourceRef<string>>();
      expect(duck.status()).toBe('resolved');
      expect(duck.value()).toBeUndefined();
      expect(duck.hasValue()).toBe(false);
      expect(orNone.status()).toBe('resolved');
      expect(orNone.value()).toEqual(NO_DUCK);
      expect(label.value()).toBe('nobody');

      id.set(2);
      await settle();
      expect(duck.value()).toEqual({ id: 2, name: 'Teal' });
      expect(orNone.value()).toEqual({ id: 2, name: 'Teal' });
      expect(label.value()).toBe('Teal');
    });

    it.each([
      ['a schema', plainStandardSchema(teal)],
      ['a schema that is a function', callableStandardSchema(teal)],
      [
        'a schema with async checks',
        plainStandardSchema(async (row: unknown) => teal(row)),
      ],
    ])('checks only that row with %s', async (_, schema) => {
      setup();
      const [good, bad] = create(() => [
        sqlResource.first(sql`FROM ducks ORDER BY id = 2 DESC`, schema),
        sqlResource.first(sql`FROM ducks ORDER BY id`, schema),
      ]);
      await settle();

      expectTypeOf(good).toEqualTypeOf<SqlResourceRef<string | undefined>>();
      expect(good.value()).toBe('Duck: Teal');
      expect(teal).toHaveBeenCalledTimes(2);
      expect(bad.error()).toBeInstanceOf(SqlRowValidationError);
      expect(bad.error()).toMatchObject({
        index: 0,
        query: { text: 'FROM ducks ORDER BY id' },
      });
    });

    it('keeps the last row while a new query runs, and not one from before no row', async () => {
      setup();
      const id = signal<number | undefined>(1);
      const duck = create(() =>
        sqlResource.first<Duck>(
          ({ sql }) =>
            id() === undefined
              ? undefined
              : sql`SELECT id, name FROM ducks WHERE id = ${id()}`,
          { keepPrevious: true, defaultValue: NO_DUCK },
        ),
      );
      await settle();
      const load = (next: number | undefined) => {
        id.set(next);
        TestBed.tick();
        return duck.value().name;
      };

      expect(load(9)).toBe('Mallard');
      expect(duck.status()).toBe('loading');
      await settle();
      expect(duck.value()).toEqual(NO_DUCK);

      expect(load(2)).toBe('none');
      await settle();
      expect(duck.value().name).toBe('Teal');

      expect(load(undefined)).toBe('none');
      expect(duck.status()).toBe('idle');
    });

    it('compares two rows with equal, and never undefined', async () => {
      setup();
      const equal = vi.fn((a: Duck, b: Duck) => a.id === b.id);
      const duck = create(() =>
        sqlResource.first<Duck>(sql`SELECT id, name FROM ducks ORDER BY id`, {
          equal,
        }),
      );
      await settle();
      const before = duck.value();
      duck.reload();
      await settle();

      expect(duck.value()).toBe(before);
      expect(equal).toHaveBeenCalled();
      for (const pair of equal.mock.calls)
        expect(pair).toEqual([before, before]);
    });
  });

  describe('sqlResource.scalar()', () => {
    it('gives the only column of the first row, and follows signals', async () => {
      setup();
      const from = signal(1);
      const count = create(() =>
        sqlResource.scalar<number>(
          ({ sql }) => sql`SELECT count(*) FROM ducks WHERE id >= ${from()}`,
          { defaultValue: 0 },
        ),
      );
      expect(count.value()).toBe(0);
      await settle();
      expectTypeOf(count).toEqualTypeOf<SqlResourceRef<number>>();
      expect(count.value()).toBe(3);

      from.set(3);
      await settle();
      expect(count.value()).toBe(1);
    });

    it('gives undefined, or the default value, when there is no row', async () => {
      setup();
      const none = sql`SELECT name FROM ducks WHERE id = 9`;
      const [name, orNobody] = create(() => [
        sqlResource.scalar<string>(none),
        sqlResource.scalar<string>(none, { defaultValue: 'nobody' }),
      ]);
      await settle();

      expectTypeOf(name).toEqualTypeOf<SqlResourceRef<string | undefined>>();
      expect(name.status()).toBe('resolved');
      expect(name.value()).toBeUndefined();
      expect(orNobody.value()).toBe('nobody');
    });

    it('gives null for a NULL, also with a default value', async () => {
      setup();
      const price = create(() =>
        sqlResource.scalar<number | null>(
          sql`SELECT price FROM ducks WHERE id = 2`,
          { defaultValue: 0 },
        ),
      );
      await settle();

      expect(price.value()).toBeNull();
      expect(price.hasValue()).toBe(true);
    });

    it('keeps the last value while a new query runs, also a NULL', async () => {
      setup();
      const id = signal(1);
      const price = create(() =>
        sqlResource.scalar<number | null>(
          ({ sql }) => sql`SELECT price::DOUBLE FROM ducks WHERE id = ${id()}`,
          { keepPrevious: true, defaultValue: 0 },
        ),
      );
      await settle();

      id.set(2);
      TestBed.tick();
      expect(price.status()).toBe('loading');
      expect(price.value()).toBe(12.5);
      await settle();
      expect(price.value()).toBeNull();

      id.set(3);
      TestBed.tick();
      expect(price.status()).toBe('loading');
      expect(price.value()).toBeNull();
      await settle();
      expect(price.value()).toBe(30);
    });

    it('fails for more than one column, and says which', async () => {
      setup();
      const query = sql`SELECT id, name FROM ducks`;
      const value = create(() => sqlResource.scalar(query));
      await settle();

      expectTypeOf(value).toEqualTypeOf<SqlResourceRef<unknown>>();
      expect(value.status()).toBe('error');
      expect(value.error()).toBeInstanceOf(SqlResultError);
      expect(value.error()).toMatchObject({
        code: 'too-many-columns',
        columns: ['id', 'name'],
        query: { text: query.text },
        message: expect.stringContaining('this one has 2: "id", "name"'),
      });
    });

    it('does not take a parser', () => {
      const call = () =>
        // @ts-expect-error The value has a type parameter, and nothing to check it.
        sqlResource.scalar(sql`SELECT 1`, (row: SqlRow) => row);
      expect(call).toBeTypeOf('function');
    });

    it('compares two values with equal', async () => {
      setup();
      const shift = signal(0);
      const near = create(() =>
        sqlResource.scalar<number>(({ sql }) => sql`SELECT 10 + ${shift()}`, {
          equal: (a, b) => Math.abs(a - b) < 5,
          keepPrevious: true,
        }),
      );
      await settle();
      expect(near.value()).toBe(10);
      shift.set(1);
      await settle();
      expect(near.value()).toBe(10);
      shift.set(9);
      await settle();
      expect(near.value()).toBe(19);
    });
  });

  describe.each(['first', 'scalar'] as const)('sqlResource.%s()', (name) => {
    const run: (
      query: SqlResourceQuery,
      options?: { injector: Injector },
    ) => ResourceRef<unknown> = sqlResource[name];
    /** The number in what the helper gives for `SELECT … AS n`. */
    const numberOf = (value: unknown) =>
      name === 'first' ? (value as { n: number } | undefined)?.n : value;

    it('needs an injection context or an injector, and names itself', async () => {
      setup();
      expect(() => run(sql`SELECT 1 AS n`)).toThrow(
        `sqlResource.${name}() can only be used within an injection context`,
      );

      const one = run(sql`SELECT 1 AS n`, {
        injector: TestBed.inject(Injector),
      });
      await settle();
      expect(numberOf(one.value())).toBe(1);
    });

    it('runs nothing while the query function gives undefined or null', async () => {
      const calls = setup();
      const id = signal<number | null | undefined>(undefined);
      const one = create(() =>
        run(({ sql }) => {
          const n = id();
          return typeof n === 'number' ? sql`SELECT ${n} AS n` : (n as null);
        }),
      );
      for (const skip of [undefined, null]) {
        id.set(skip);
        await settle();
        expect(one.status()).toBe('idle');
      }
      expect(calls.prepared).toEqual([]);

      id.set(7);
      await settle();
      expect(numberOf(one.value())).toBe(7);
    });

    it('follows a table() and another resource with chain()', async () => {
      setup();
      const from = create(() => resource({ loader: async () => 2 }));
      const count = create(() =>
        run(
          ({ sql, table, chain }) =>
            sql`SELECT count(*) AS n FROM ${table('ducks')} WHERE id >= ${chain(from)}`,
        ),
      );
      await settle();
      expect(numberOf(count.value())).toBe(2);

      await TestBed.inject(DuckDB).exec(sql`DELETE FROM ducks WHERE id = 3`, {
        changes: ['ducks'],
      });
      await settle();
      expect(numberOf(count.value())).toBe(1);
    });

    it('goes into the error state with the error of DuckDB', async () => {
      setup();
      const one = create(() => run(sql`SELECT n FROM geese`));
      await settle();
      expect(one.error()).toBeInstanceOf(SqlQueryError);
    });

    it('stays idle on the server', async () => {
      const calls = setup({ provide: PLATFORM_ID, useValue: 'server' });
      const one = create(() => run(sql`SELECT 1 AS n`));
      await settle();
      expect(one.status()).toBe('idle');
      expect(calls.queries).toEqual([]);
    });
  });

  it('names sqlResource() itself outside an injection context', () => {
    expect(() => sqlResource(sql`SELECT 1`)).toThrow(
      'sqlResource() can only be used within an injection context',
    );
  });
});
