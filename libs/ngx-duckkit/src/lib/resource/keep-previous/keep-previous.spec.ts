import {
  ApplicationRef,
  PLATFORM_ID,
  ResourceRef,
  computed,
  isWritableSignal,
  resource,
  signal,
} from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  NodeDuckDBCalls,
  nodeDuckDB,
  startBlockingDuckDB,
} from '../../../testing/node-duckdb';
import { SqlRow } from '../../core/rows/types';
import { DuckDB, provideDuckDB } from '../../database/duckdb/duckdb';
import { SqlQueryError } from '../../database/errors/errors';
import { sqlResource } from '../sql-resource/sql-resource';
import { SqlResourceRef } from '../sql-resource/types';

interface Duck {
  name: string;
}

const settle = () => TestBed.inject(ApplicationRef).whenStable();
const create = <T>(factory: () => T): T =>
  TestBed.runInInjectionContext(factory);

const MALLARD = [{ name: 'Mallard' }];
const TEAL = [{ name: 'Teal' }];
const LOCAL = [{ name: 'Local' }];

describe('sqlResource with keepPrevious', () => {
  let blocking: Awaited<ReturnType<typeof startBlockingDuckDB>>;
  let calls: NodeDuckDBCalls;

  beforeAll(async () => {
    blocking = await startBlockingDuckDB();
    blocking.connect().query(`
      CREATE OR REPLACE TABLE kept_ducks AS
      SELECT * FROM (VALUES (1, 'Mallard'), (2, 'Teal')) t(id, name)`);
  }, 30_000);

  beforeEach(() => {
    const engine = nodeDuckDB(blocking);
    calls = engine.calls;
    TestBed.configureTestingModule({
      providers: [provideDuckDB({ instantiate: async () => engine.db })],
    });
  });

  /** The duck with this id. No id is idle, and an id of 0 fails in DuckDB. */
  function setup(first: number | undefined = 1) {
    const id = signal<number | undefined>(first);
    const ducks = create(() =>
      sqlResource<Duck>(
        ({ sql }) => {
          const i = id();
          if (i === undefined) return undefined;
          return i === 0
            ? sql`SELECT * FROM geese`
            : sql`SELECT name FROM kept_ducks WHERE id = ${i}`;
        },
        { defaultValue: [], keepPrevious: true },
      ),
    );
    return { id, ducks };
  }

  /** Checks value(), hasValue(), isLoading() and snapshot() against each other. */
  function expectState(
    ducks: ResourceRef<Duck[]>,
    status: 'idle' | 'loading' | 'reloading' | 'resolved' | 'local',
    value: Duck[],
  ) {
    expect(ducks.snapshot()).toEqual({ status, value });
    expect(ducks.value()).toEqual(value);
    expect(ducks.status()).toBe(status);
    expect(ducks.hasValue()).toBe(true);
    expect(ducks.isLoading()).toBe(
      status === 'loading' || status === 'reloading',
    );
  }

  it('holds the last rows while a new query runs', async () => {
    const { id, ducks } = setup();
    expectState(ducks, 'loading', []);
    await settle();
    expectState(ducks, 'resolved', MALLARD);

    id.set(2);
    expectState(ducks, 'loading', MALLARD);
    TestBed.tick();
    expectState(ducks, 'loading', MALLARD);

    await settle();
    expectState(ducks, 'resolved', TEAL);
  });

  it('falls back to the default value without the option', async () => {
    const id = signal(1);
    const ducks = create(() =>
      sqlResource<Duck>(
        ({ sql }) => sql`SELECT name FROM kept_ducks WHERE id = ${id()}`,
        { defaultValue: [], keepPrevious: false },
      ),
    );
    await settle();
    expect(ducks.value()).toEqual(MALLARD);

    id.set(2);
    expectState(ducks, 'loading', []);
  });

  it('is undefined, with no value, during the first load without a default value', async () => {
    const id = signal(1);
    const ducks = create(() =>
      sqlResource<Duck>(
        ({ sql }) => sql`SELECT name FROM kept_ducks WHERE id = ${id()}`,
        { keepPrevious: true },
      ),
    );
    expectTypeOf(ducks).toEqualTypeOf<SqlResourceRef<Duck[] | undefined>>();
    expect(ducks.value()).toBeUndefined();
    expect(ducks.hasValue()).toBe(false);

    await settle();
    id.set(2);
    expect(ducks.hasValue()).toBe(true);
    if (ducks.hasValue()) expectTypeOf(ducks.value()).toEqualTypeOf<Duck[]>();
    expect(ducks.value()).toEqual(MALLARD);
  });

  it('has the rows of the last load even when nothing read them', async () => {
    const { id, ducks } = setup();
    await settle();

    id.set(2);
    expect(ducks.value()).toEqual(MALLARD);
  });

  it('has the rows of the last load when only an earlier load was read', async () => {
    const { id, ducks } = setup();
    await settle();
    id.set(2);
    expectState(ducks, 'loading', MALLARD);
    await settle();

    // Loading again: the status is as it was when it was last read.
    id.set(1);
    TestBed.tick();
    expectState(ducks, 'loading', TEAL);
  });

  it('forgets the rows when it goes idle', async () => {
    const { id, ducks } = setup();
    await settle();

    id.set(undefined);
    expectState(ducks, 'idle', []);
    id.set(2);
    expectState(ducks, 'loading', []);
  });

  it('forgets the rows when it went idle and nothing read that', async () => {
    const { id, ducks } = setup();
    await settle();
    id.set(2);
    expectState(ducks, 'loading', MALLARD);

    id.set(undefined);
    TestBed.tick();
    id.set(1);
    expectState(ducks, 'loading', []);
    await settle();
    expectState(ducks, 'resolved', MALLARD);
  });

  it('has no value after an error, and the last good rows during the next load', async () => {
    const { id, ducks } = setup();
    await settle();

    id.set(0);
    expectState(ducks, 'loading', MALLARD);
    await settle();
    expect(ducks.status()).toBe('error');
    expect(ducks.error()).toBeInstanceOf(SqlQueryError);
    expect(ducks.hasValue()).toBe(false);
    expect(() => ducks.value()).toThrow();
    expect(ducks.snapshot()).toEqual({
      status: 'error',
      error: ducks.error(),
    });

    ducks.reload();
    expectState(ducks, 'reloading', MALLARD);
    await settle();
    expect(ducks.status()).toBe('error');

    id.set(2);
    expectState(ducks, 'loading', MALLARD);
    await settle();
    expectState(ducks, 'resolved', TEAL);
  });

  it('keeps the rows during reload(), and runs the query again', async () => {
    const { ducks } = setup();
    await settle();

    expect(ducks.reload()).toBe(true);
    expectState(ducks, 'reloading', MALLARD);
    expect(ducks.reload()).toBe(false);
    await settle();

    expectState(ducks, 'resolved', MALLARD);
    expect(calls.prepared).toHaveLength(2);
  });

  it('counts rows from set() and update() as the last ones', async () => {
    const { id, ducks } = setup();
    await settle();

    ducks.set(LOCAL);
    id.set(2);
    expectState(ducks, 'loading', LOCAL);

    // While loading, update() gets the rows that value() shows, and stops the load.
    ducks.update((rows) => [...rows, ...TEAL]);
    expectState(ducks, 'local', [...LOCAL, ...TEAL]);
    await settle();
    expectState(ducks, 'local', [...LOCAL, ...TEAL]);

    ducks.value.update((rows) => rows.slice(1));
    expectState(ducks, 'local', TEAL);
    ducks.value.set(LOCAL);
    id.set(1);
    expectState(ducks, 'loading', LOCAL);
  });

  it('handles set() before the first read of the resource when using chain()', async () => {
    const key = signal(1);
    const id = create(() =>
      resource({ params: () => key(), loader: async ({ params }) => params }),
    );
    const ducks = create(() =>
      sqlResource<Duck>(
        ({ chain, sql }) =>
          sql`SELECT name FROM kept_ducks WHERE id = ${chain(id)}`,
        { defaultValue: [], keepPrevious: true },
      ),
    );
    ducks.set(LOCAL);
    expectState(ducks, 'local', LOCAL);
  });

  it('keeps rows set while idle, also when the query function runs again and stays idle', async () => {
    const id = signal<number | undefined>(undefined);
    const other = signal(1);
    const ducks = create(() =>
      sqlResource<Duck>(
        ({ sql }) => {
          other();
          const i = id();
          return i
            ? sql`SELECT name FROM kept_ducks WHERE id = ${i}`
            : undefined;
        },
        { defaultValue: [], keepPrevious: true },
      ),
    );
    await settle();
    ducks.set(LOCAL);
    other.set(2);
    TestBed.tick();
    expectState(ducks, 'local', LOCAL);

    id.set(1);
    expectState(ducks, 'loading', LOCAL);
  });

  it('returns to the default value when destroyed, and ignores set()', async () => {
    const { ducks } = setup();
    await settle();

    ducks.destroy();
    expectState(ducks, 'idle', []);
    ducks.set(LOCAL);
    expectState(ducks, 'idle', []);
    expect(ducks.reload()).toBe(false);
  });

  it('does not show the rows again when the query changes after destroy()', async () => {
    const { id, ducks } = setup();
    await settle();

    ducks.destroy();
    id.set(2);
    expect(ducks.value()).toEqual([]);
  });

  it('gives read-only views that keep the rows too', async () => {
    const { id, ducks } = setup();
    const view = ducks.asReadonly();
    const value = ducks.value.asReadonly();
    expect(view).not.toBe(ducks);
    expect(ducks.asReadonly()).toBe(view);
    expect(isWritableSignal(ducks.value)).toBe(true);
    expect(isWritableSignal(view.value)).toBe(false);
    expect(isWritableSignal(value)).toBe(false);
    expect('set' in view).toBe(false);
    expect('update' in view).toBe(false);
    expect('reload' in view).toBe(false);
    expect('destroy' in view).toBe(false);
    expect('asReadonly' in view).toBe(false);
    await settle();

    id.set(2);
    expect(view.isLoading()).toBe(true);
    expect(view.hasValue()).toBe(true);
    expect(view.value()).toEqual(MALLARD);
    expect(view.snapshot()).toEqual({ status: 'loading', value: MALLARD });
    expect(value()).toEqual(MALLARD);
  });

  it('does not notify when equal says that the new rows are the same', async () => {
    const id = signal(1);
    const equal = vi.fn(
      (a: SqlRow[], b: SqlRow[]) => JSON.stringify(a) === JSON.stringify(b),
    );
    const ducks = create(() =>
      sqlResource(
        ({ sql }) => sql`SELECT 'Mallard' AS name WHERE ${id()} > 0`,
        { equal, keepPrevious: true },
      ),
    );
    let runs = 0;
    const names = computed(
      () => (runs++, ducks.value()?.map((d) => d['name'])),
    );
    await settle();
    expect(names()).toEqual(['Mallard']);
    const before = runs;

    id.set(2);
    names();
    await settle();
    expect(ducks.status()).toBe('resolved');
    expect(names()).toEqual(['Mallard']);
    expect(runs).toBe(before);
    for (const [a, b] of equal.mock.calls) {
      expect(Array.isArray(a) && Array.isArray(b)).toBe(true);
    }
  });

  it('keeps the rows while a chained resource loads, and forgets them when that is idle', async () => {
    const key = signal<number | undefined>(1);
    const id = create(() =>
      resource({ params: () => key(), loader: async ({ params }) => params }),
    );
    const ducks = create(() =>
      sqlResource<Duck>(
        ({ chain, sql }) =>
          sql`SELECT name FROM kept_ducks WHERE id = ${chain(id)}`,
        { defaultValue: [], keepPrevious: true },
      ),
    );
    await settle();
    expectState(ducks, 'resolved', MALLARD);

    key.set(2);
    expect(id.isLoading()).toBe(true);
    expectState(ducks, 'loading', MALLARD);
    await settle();
    expectState(ducks, 'resolved', TEAL);

    key.set(undefined);
    TestBed.tick();
    key.set(1);
    expectState(ducks, 'loading', []);
    await settle();
    expectState(ducks, 'resolved', MALLARD);
  });

  it('can be chained: a resource that reads it waits for the new rows', async () => {
    const { id, ducks } = setup();
    const names = create(() =>
      sqlResource<Duck>(({ chain, sql }) => {
        const [duck] = chain(ducks);
        return sql`SELECT upper(${duck.name}) AS name`;
      }),
    );
    await settle();
    expect(names.value()).toEqual([{ name: 'MALLARD' }]);

    id.set(2);
    expect(names.status()).toBe('loading');
    await settle();
    expect(names.value()).toEqual([{ name: 'TEAL' }]);
  });

  it('keeps parsed rows', async () => {
    const id = signal(1);
    const names = create(() =>
      sqlResource(
        ({ sql }) => sql`SELECT name FROM kept_ducks WHERE id = ${id()}`,
        (row) => String(row['name']),
        { defaultValue: [], keepPrevious: true },
      ),
    );
    expectTypeOf(names).toEqualTypeOf<SqlResourceRef<string[]>>();
    await settle();

    id.set(2);
    expect(names.isLoading()).toBe(true);
    expect(names.value()).toEqual(['Mallard']);
  });

  it('stays idle on the server', async () => {
    TestBed.overrideProvider(PLATFORM_ID, { useValue: 'server' });
    const { id, ducks } = setup();
    await settle();
    id.set(2);
    await settle();
    expectState(ducks, 'idle', []);
    expect(calls.prepared).toEqual([]);
  });
});

describe('sqlResource with keepPrevious and a slow database', () => {
  it('has rows that nothing read before the next change, and never those of an outdated query', async () => {
    const pending: ((rows: SqlRow[]) => void)[] = [];
    const query = () =>
      new Promise<SqlRow[]>((resolve) => pending.push(resolve));
    TestBed.configureTestingModule({
      providers: [{ provide: DuckDB, useValue: { query } }],
    });
    const id = signal(1);
    const ducks = create(() =>
      sqlResource(({ sql }) => sql`SELECT ${id()} AS id`, {
        defaultValue: [],
        keepPrevious: true,
      }),
    );
    /** Lets the loader finish, with no change detection in between. */
    const microtasks = async () => {
      for (let i = 0; i < 20; i++) await Promise.resolve();
    };
    TestBed.tick();

    // Loaded and changed again before Angular ran any effect.
    pending[0]([{ id: 1 }]);
    await microtasks();
    id.set(2);
    expect(ducks.status()).toBe('loading');
    expect(ducks.value()).toEqual([{ id: 1 }]);
    TestBed.tick();

    // The query changed, but the effect that aborts the old one has not run yet.
    id.set(3);
    pending[1]([{ id: 2 }]);
    await microtasks();
    expect(ducks.value()).toEqual([{ id: 1 }]);
    TestBed.tick();
    id.set(4);
    expect(ducks.value()).toEqual([{ id: 1 }]);
    TestBed.tick();

    // Aborted: its rows come too late.
    pending[2]([{ id: 3 }]);
    await microtasks();
    id.set(5);
    expect(ducks.value()).toEqual([{ id: 1 }]);
    TestBed.tick();

    pending[4]([{ id: 5 }]);
    await settle();
    expect(ducks.value()).toEqual([{ id: 5 }]);
  });
});
