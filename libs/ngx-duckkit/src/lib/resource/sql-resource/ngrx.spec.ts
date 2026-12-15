import { ApplicationRef, computed, linkedSignal, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  getState,
  patchState,
  signalStore,
  withComputed,
  withLinkedState,
  withMethods,
  withProps,
  withState,
} from '@ngrx/signals';
import {
  extendResource,
  withPreviousValueOnLoading,
} from '@ngrx/signals/resource';
import { nodeDuckDB, startBlockingDuckDB } from '../../../testing/node-duckdb';
import { provideDuckDB } from '../../database/duckdb/duckdb';
import { sqlResource } from './sql-resource';

interface Duck {
  name: string;
}

// sqlResource() returns a plain Angular ResourceRef, so NgRx needs no adapter:
// withProps() runs in an injection context, and the resource reads store state like any signal.
const DucksStore = signalStore(
  withState({ region: 'EMEA' }),
  withProps(({ region }) => ({
    _ducks: sqlResource<Duck>(
      ({ sql }) =>
        sql`SELECT name FROM ducks WHERE region = ${region()} ORDER BY id`,
    ),
  })),
  // The last rows that finished loading, kept while the next query runs so lists do not flash empty.
  withLinkedState(({ _ducks }) => ({
    ducks: linkedSignal<Duck[] | undefined, Duck[]>({
      source: () => (_ducks.hasValue() ? _ducks.value() : undefined),
      computation: (rows, previous) => rows ?? previous?.value ?? [],
    }),
  })),
  withComputed(({ ducks, _ducks }) => ({
    names: computed(() => ducks().map((d) => d.name)),
    loading: computed(() => _ducks.isLoading()),
  })),
  withMethods((store) => ({
    setRegion(region: string) {
      patchState(store, { region });
    },
  })),
);

describe('sqlResource with NgRx', () => {
  const settle = () => TestBed.inject(ApplicationRef).whenStable();

  beforeEach(async () => {
    const blocking = await startBlockingDuckDB();
    blocking.connect().query(`
      CREATE TABLE ducks AS SELECT * FROM (VALUES
        (1, 'Mallard', 'EMEA'), (2, 'Teal', 'EMEA'), (3, 'Mandarin', 'APAC')
      ) t(id, name, region)`);
    const { db } = nodeDuckDB(blocking);
    TestBed.configureTestingModule({
      providers: [provideDuckDB({ instantiate: async () => db }), DucksStore],
    });
  });

  it('queries with SignalStore state and keeps the rows in serialisable state', async () => {
    const store = TestBed.inject(DucksStore);

    await settle();

    expect(store.names()).toEqual(['Mallard', 'Teal']);
    expect(getState(store)).toEqual({
      region: 'EMEA',
      ducks: [{ name: 'Mallard' }, { name: 'Teal' }],
    });
  });

  it('runs the query again when store state changes, keeping the previous rows while it loads', async () => {
    const store = TestBed.inject(DucksStore);
    await settle();
    expect(store.names()).toEqual(['Mallard', 'Teal']);

    store.setRegion('APAC');
    TestBed.tick();

    expect(store.loading()).toBe(true);
    expect(store.names()).toEqual(['Mallard', 'Teal']);

    await settle();
    expect(store.loading()).toBe(false);
    expect(store.names()).toEqual(['Mandarin']);
  });

  it('can be wrapped with extendResource() from @ngrx/signals/resource', async () => {
    const region = signal('EMEA');
    const ducks = TestBed.runInInjectionContext(() =>
      extendResource(
        sqlResource<Duck>(
          ({ sql }) =>
            sql`SELECT name FROM ducks WHERE region = ${region()} ORDER BY id`,
        ),
        withPreviousValueOnLoading(),
      ),
    );
    await settle();
    expect(ducks.value()).toEqual([{ name: 'Mallard' }, { name: 'Teal' }]);

    region.set('APAC');
    TestBed.tick();
    expect(ducks.isLoading()).toBe(true);
    expect(ducks.value()).toEqual([{ name: 'Mallard' }, { name: 'Teal' }]);

    // Read value() directly here: in @ngrx/signals 22.0.1 this extension reads no signal while
    // loading, so a computed() over it stops updating (it happens with Angular's resource() too).
    await settle();
    expect(ducks.value()).toEqual([{ name: 'Mandarin' }]);
  });
});
