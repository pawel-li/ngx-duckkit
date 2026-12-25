import { ApplicationRef, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { patchState, signalStore, withProps, withState } from '@ngrx/signals';
import { z } from 'zod';
import { nodeDuckDB, startBlockingDuckDB } from '../../../testing/node-duckdb';
import { SqlRowValidationError } from '../../core/schema/errors';
import { parseRows } from '../../core/schema/schema';
import { sql } from '../../core/sql/sql';
import { DuckDB, provideDuckDB } from '../../database/duckdb/duckdb';
import { sqlResource } from './sql-resource';

const Duck = z.object({
  id: z.number().int(),
  // `nullable()` goes last: coercing alone turns NULL into 1 January 1970.
  ringed_on: z.coerce.date().nullable(),
});

const DucksStore = signalStore(
  { protectedState: false },
  withState({ max: 1 }),
  withProps(({ max }) => ({
    ducks: sqlResource(
      ({ sql }) =>
        sql`SELECT id, ringed_on FROM ducks WHERE id <= ${max()} ORDER BY id`,
      Duck,
    ),
  })),
);

// The other tests use schemas shaped like Zod's; these use Zod itself.
describe('sqlResource with Zod', () => {
  const settle = () => TestBed.inject(ApplicationRef).whenStable();

  beforeAll(() => startBlockingDuckDB(), 30_000);

  beforeEach(async () => {
    const blocking = await startBlockingDuckDB();
    blocking.connect().query(`
      CREATE TABLE ducks AS SELECT * FROM (VALUES
        (1, DATE '2024-05-01', 'Teal'), (2, NULL, NULL), (3, DATE '2024-05-03', 'Mallard')
      ) t(id, ringed_on, name)`);
    const { db } = nodeDuckDB(blocking);
    TestBed.configureTestingModule({
      providers: [provideDuckDB({ instantiate: async () => db }), DucksStore],
    });
  });

  it('types and converts the rows of an NgRx store, and keeps NULL', async () => {
    const store = TestBed.inject(DucksStore);
    await settle();
    expect(store.ducks.value()).toEqual([
      { id: 1, ringed_on: new Date('2024-05-01') },
    ]);

    patchState(store, { max: 2 });
    await settle();
    const ducks: z.infer<typeof Duck>[] | undefined = store.ducks.value();
    expect(ducks?.[1]).toEqual({ id: 2, ringed_on: null });
  });

  it('keeps only the rows of the last state after quick changes', async () => {
    const store = TestBed.inject(DucksStore);
    for (const max of [3, 2, 3, 1]) {
      patchState(store, { max });
      TestBed.tick();
    }
    await settle();
    expect(store.ducks.value()).toHaveLength(1);
  });

  it('gives an error that the helpers of Zod read, and recovers from it', async () => {
    const max = signal(3);
    const ducks = TestBed.runInInjectionContext(() =>
      sqlResource(
        ({ sql }) =>
          sql`SELECT name FROM ducks WHERE id <= ${max()} ORDER BY id`,
        // NULL is not a missing column, so optional() does not take it.
        z.object({ name: z.string().optional() }),
      ),
    );
    await settle();

    expect(ducks.status()).toBe('error');
    const error = ducks.error() as SqlRowValidationError & z.ZodError;
    expect(error).toBeInstanceOf(SqlRowValidationError);
    expect(error.index).toBe(1);
    expect(z.prettifyError(error)).toContain('at name');
    expect(z.flattenError(error).fieldErrors).toHaveProperty('name');

    max.set(1);
    await settle();
    expect(ducks.value()).toEqual([{ name: 'Teal' }]);
  });

  it("checks only the first row with validate: 'first', and refuses to convert it", async () => {
    const Named = z.object({ id: z.number(), name: z.string() });
    const query = sql`SELECT id, name FROM ducks ORDER BY id`;
    const [all, first, dates, stripped] = TestBed.runInInjectionContext(() => [
      sqlResource(query, Named),
      sqlResource(query, Named, { validate: 'first', defaultValue: [] }),
      sqlResource(sql`SELECT id, ringed_on FROM ducks ORDER BY id`, Duck, {
        validate: 'first',
      }),
      sqlResource(query, z.object({ id: z.number() }), { validate: 'first' }),
    ]);
    await settle();

    expect(all.error()).toMatchObject({ code: 'row-invalid', index: 1 });
    expect(first.value()).toEqual([
      { id: 1, name: 'Teal' },
      { id: 2, name: null },
      { id: 3, name: 'Mallard' },
    ]);
    for (const [resource, column] of [
      [dates, '"ringed_on"'],
      [stripped, '"name"'],
    ] as const) {
      expect(resource.error()).toMatchObject({ code: 'row-changed' });
      expect(resource.error()?.message).toContain(column);
    }
  });

  it('checks the row of first(), and rows for parseRows()', async () => {
    const query = sql`SELECT id, ringed_on FROM ducks ORDER BY id`;
    const teal = { id: 1, ringed_on: new Date('2024-05-01') };
    const [first, wrong] = TestBed.runInInjectionContext(() => [
      sqlResource.first(query, Duck),
      sqlResource.first(query, z.object({ id: z.string() })),
    ]);
    await settle();
    expect(first.value()).toEqual(teal);
    expect(wrong.error()).toBeInstanceOf(SqlRowValidationError);

    const rows = await TestBed.inject(DuckDB).query(query);
    expect((await parseRows(rows, Duck))[0]).toEqual(teal);
  });

  it('takes validate only with a schema for a list of rows', () => {
    const query = sql`SELECT id FROM ducks`;
    const validate = 'first' as const;
    const calls = [
      // @ts-expect-error There is no schema.
      () => sqlResource(query, { validate }),
      // @ts-expect-error It checks one row anyway.
      () => sqlResource.first(query, Duck, { validate }),
      // @ts-expect-error It has no schema.
      () => sqlResource.scalar(query, { validate }),
      // @ts-expect-error To check nothing, leave out the schema.
      () => sqlResource(query, Duck, { validate: 'none' }),
    ];
    expect(calls).toHaveLength(4);
  });

  it('waits for async checks and transforms', async () => {
    const names = TestBed.runInInjectionContext(() =>
      sqlResource(
        ({ sql }) => sql`SELECT id FROM ducks ORDER BY id`,
        z
          .object({ id: z.number().refine(async (id) => id > 0) })
          .transform(async ({ id }) => `duck ${id}`),
      ),
    );
    await settle();
    expect(names.value()).toEqual(['duck 1', 'duck 2', 'duck 3']);
  });
});
