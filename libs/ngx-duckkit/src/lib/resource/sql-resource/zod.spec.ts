import { ApplicationRef, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { patchState, signalStore, withProps, withState } from '@ngrx/signals';
import { z } from 'zod';
import { nodeDuckDB, startBlockingDuckDB } from '../../../testing/node-duckdb';
import { SqlRowValidationError } from '../../core/schema/errors';
import { provideDuckDB } from '../../database/duckdb/duckdb';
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
