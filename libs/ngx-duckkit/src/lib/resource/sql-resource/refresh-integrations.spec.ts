import { ApplicationRef, Component, computed, inject } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  patchState,
  signalStore,
  withComputed,
  withMethods,
  withProps,
  withState,
} from '@ngrx/signals';
import {
  QueryClient,
  injectMutation,
  injectQuery,
  provideTanStackQuery,
} from '@tanstack/angular-query';
import {
  NodeDuckDBCalls,
  nodeDuckDB,
  startBlockingDuckDB,
} from '../../../testing/node-duckdb';
import { DUCKKIT_ERROR_CODE } from '../../core/errors/constants';
import { sql } from '../../core/sql/sql';
import { DuckDB, provideDuckDB } from '../../database/duckdb/duckdb';
import { DuckDBTableFile } from '../../database/tables/types';
import { sqlResource } from './sql-resource';

// Each test waits for DuckDB, which takes seconds on a busy machine.
vi.setConfig({ testTimeout: 30_000 });

interface Order {
  id: number;
  region: string;
}

const csv = (text: string): DuckDBTableFile => ({
  data: new TextEncoder().encode(text),
  format: 'csv',
});

const OLD_ORDERS = 'id,region\n1,EMEA\n2,APAC';
const NEW_ORDERS = 'id,region\n1,EMEA\n2,APAC\n3,EMEA\n4,APAC';

// DuckDB.refresh() and table() with the libraries that apps combine them with.
describe('DuckDB.refresh() with other libraries', () => {
  let calls: NodeDuckDBCalls;
  /** What the loader of `orders` gives the next time it is called. */
  let loadOrders: () => Promise<DuckDBTableFile>;
  const settle = () => TestBed.inject(ApplicationRef).whenStable();
  const ordersAre = (text: string) => (loadOrders = async () => csv(text));

  /** How many times a query that contains `text` ran, prepared or not. */
  const runs = (text: string) =>
    [...calls.queries, ...calls.prepared.map((call) => call.text)].filter(
      (query) => query.includes(text),
    ).length;

  /** Makes the next load of `orders` wait until `give()` is called. */
  const holdOrders = () => {
    let give!: (text: string) => void;
    const file = new Promise<DuckDBTableFile>((resolve) => {
      give = (text) => resolve(csv(text));
    });
    const asked = new Promise<void>((resolve) => {
      loadOrders = () => {
        resolve();
        return file;
      };
    });
    return { asked, give };
  };

  // One engine for all tests, as `tables` replaces what the last one left.
  let blocking: Awaited<ReturnType<typeof startBlockingDuckDB>>;
  beforeAll(async () => {
    blocking = await startBlockingDuckDB();
  }, 30_000);

  beforeEach(() => {
    const node = nodeDuckDB(blocking);
    calls = node.calls;
    ordersAre(OLD_ORDERS);
    TestBed.configureTestingModule({
      providers: [
        provideDuckDB({
          instantiate: async () => node.db,
          tables: {
            orders: () => loadOrders(),
            customers: async () => csv('id,name\n1,Ada\n2,Grace'),
          },
        }),
      ],
    });
  });

  describe('TanStack Query', () => {
    let client: QueryClient;

    beforeEach(() => {
      client = new QueryClient({
        defaultOptions: {
          queries: {
            networkMode: 'always',
            retry: false,
            staleTime: Infinity,
          },
          mutations: { networkMode: 'always' },
        },
      });
      TestBed.configureTestingModule({
        providers: [provideTanStackQuery(() => client)],
      });
    });

    afterEach(() => client.clear());

    const injectOrders = (region: string) => {
      const duckdb = inject(DuckDB);
      return injectQuery(() => ({
        queryKey: ['orders', region] as const,
        queryFn: ({ queryKey: [, region], signal }) =>
          duckdb.query<Order>(
            sql`SELECT * FROM orders WHERE region = ${region} ORDER BY id`,
            { signal },
          ),
      }));
    };

    const injectOrderCount = () => {
      const duckdb = inject(DuckDB);
      return injectQuery(() => ({
        queryKey: ['orders', 'count'],
        queryFn: ({ signal }) =>
          duckdb.query<{ n: number }>(sql`SELECT count(*) AS n FROM orders`, {
            signal,
          }),
      }));
    };

    const injectCustomers = () => {
      const duckdb = inject(DuckDB);
      return injectQuery(() => ({
        queryKey: ['customers'],
        queryFn: ({ signal }) =>
          duckdb.query<{ name: string }>(
            sql`SELECT name FROM customers ORDER BY id`,
            { signal },
          ),
      }));
    };

    const injectRefresh = () => {
      const duckdb = inject(DuckDB);
      const client = inject(QueryClient);
      return injectMutation(() => ({
        mutationFn: () => duckdb.refresh('orders'),
        onSuccess: () => client.invalidateQueries({ queryKey: ['orders'] }),
      }));
    };

    const run = <T>(fn: () => T) => TestBed.runInInjectionContext(fn);

    it('keeps the cached rows after refresh(), until the key is invalidated', async () => {
      const orders = run(() => injectOrders('EMEA'));
      await settle();
      const cached = orders.data();
      expect(cached).toEqual([{ id: 1, region: 'EMEA' }]);

      ordersAre(NEW_ORDERS);
      await TestBed.inject(DuckDB).refresh('orders');
      await settle();
      expect(orders.data()).toBe(cached);
      expect(runs('FROM orders WHERE')).toBe(1);

      await client.invalidateQueries({ queryKey: ['orders'] });
      await settle();
      expect(orders.data()).toEqual([
        { id: 1, region: 'EMEA' },
        { id: 3, region: 'EMEA' },
      ]);
      expect(runs('FROM orders WHERE')).toBe(2);
    });

    it('updates every query under the key from a mutation, and no other', async () => {
      const { emea, apac, count, customers, refresh } = run(() => ({
        emea: injectOrders('EMEA'),
        apac: injectOrders('APAC'),
        count: injectOrderCount(),
        customers: injectCustomers(),
        refresh: injectRefresh(),
      }));
      await settle();
      const names = customers.data();
      expect(names).toEqual([{ name: 'Ada' }, { name: 'Grace' }]);
      expect(count.data()).toEqual([{ n: 2 }]);

      ordersAre(NEW_ORDERS);
      await refresh.mutateAsync();
      await settle();

      expect(refresh.isSuccess()).toBe(true);
      expect(emea.data()?.map(({ id }) => id)).toEqual([1, 3]);
      expect(apac.data()?.map(({ id }) => id)).toEqual([2, 4]);
      expect(count.data()).toEqual([{ n: 4 }]);
      expect(runs('FROM orders WHERE')).toBe(4);
      expect(runs('count(*) AS n FROM orders')).toBe(2);
      expect(customers.data()).toBe(names);
      expect(runs('FROM customers')).toBe(1);
    });

    it('shows the cached rows while the mutation waits for the file', async () => {
      const { orders, refresh } = run(() => ({
        orders: injectOrders('EMEA'),
        refresh: injectRefresh(),
      }));
      await settle();

      const file = holdOrders();
      const done = refresh.mutateAsync();
      await file.asked;
      expect(client.isMutating()).toBe(1);
      expect(orders.data()).toEqual([{ id: 1, region: 'EMEA' }]);
      expect(orders.isFetching()).toBe(false);

      file.give(NEW_ORDERS);
      await done;
      await settle();
      expect(client.isMutating()).toBe(0);
      expect(orders.data()).toHaveLength(2);
    });

    it.each([
      [
        'the loader rejects',
        async () => {
          throw new Error('No network');
        },
      ],
      [
        'DuckDB cannot read the file',
        async (): Promise<DuckDBTableFile> => ({
          data: new TextEncoder().encode('not parquet'),
          format: 'parquet',
        }),
      ],
    ])(
      'gives the error, invalidates nothing and keeps the rows when %s',
      async (_, load) => {
        const { orders, refresh } = run(() => ({
          orders: injectOrders('EMEA'),
          refresh: injectRefresh(),
        }));
        await settle();
        const cached = orders.data();
        const invalidate = vi.spyOn(client, 'invalidateQueries');

        loadOrders = load;
        await expect(refresh.mutateAsync()).rejects.toMatchObject({
          code: DUCKKIT_ERROR_CODE.REFRESH_FAILED,
        });
        await settle();

        expect(refresh.error()).toMatchObject({
          code: 'refresh-failed',
          cause: expect.any(Error),
        });
        expect(invalidate).not.toHaveBeenCalled();
        expect(orders.data()).toBe(cached);
        expect(orders.isStale()).toBe(false);
        expect(runs('FROM orders WHERE')).toBe(1);

        // The table itself has its rows too, not only the cache.
        await client.refetchQueries({ queryKey: ['orders'] });
        await settle();
        expect(orders.data()).toEqual([{ id: 1, region: 'EMEA' }]);

        // Another try works, and clears the error.
        ordersAre(NEW_ORDERS);
        await refresh.mutateAsync();
        await settle();
        expect(refresh.error()).toBeNull();
        expect(orders.data()).toHaveLength(2);
      },
    );

    it('runs the SQL once for two components that share a key', async () => {
      @Component({
        selector: 'lib-orders',
        template: `@for (order of orders.data(); track order.id) {
          <li>{{ order.id }}</li>
        }`,
      })
      class Orders {
        readonly orders = injectOrders('EMEA');
      }
      const fixtures = [
        TestBed.createComponent(Orders),
        TestBed.createComponent(Orders),
      ];
      const items = () =>
        fixtures.map(({ nativeElement }) =>
          Array.from(
            (nativeElement as HTMLElement).querySelectorAll('li'),
            (item) => item.textContent,
          ),
        );
      const stable = () =>
        Promise.all(fixtures.map((fixture) => fixture.whenStable()));
      const refresh = run(injectRefresh);
      await stable();
      expect(items()).toEqual([['1'], ['1']]);
      expect(runs('FROM orders WHERE')).toBe(1);

      ordersAre(NEW_ORDERS);
      await refresh.mutateAsync();
      await stable();
      expect(items()).toEqual([
        ['1', '3'],
        ['1', '3'],
      ]);
      expect(runs('FROM orders WHERE')).toBe(2);
    });
  });

  describe.each([{ keepPrevious: false }, { keepPrevious: true }])(
    'NgRx SignalStore, with keepPrevious: $keepPrevious',
    ({ keepPrevious }) => {
      const OrdersStore = signalStore(
        withState({ region: 'EMEA' }),
        withProps(({ region }) => ({
          _duckdb: inject(DuckDB),
          orders: sqlResource<Order>(
            ({ sql, table }) =>
              sql`SELECT * FROM ${table('orders')} WHERE region = ${region()} ORDER BY id`,
            { keepPrevious },
          ),
        })),
        withComputed(({ orders }) => ({
          ids: computed(() => orders.value()?.map(({ id }) => id)),
        })),
        withMethods((store) => ({
          setRegion: (region: string) => patchState(store, { region }),
          refresh: () => store._duckdb.refresh('orders'),
          refreshCustomers: () => store._duckdb.refresh('customers'),
        })),
      );
      const ordersRuns = () => runs('WHERE region');

      beforeEach(() =>
        TestBed.configureTestingModule({ providers: [OrdersStore] }),
      );

      it('follows refresh() called from a method, and filters still work', async () => {
        const store = TestBed.inject(OrdersStore);
        await settle();
        expect(store.ids()).toEqual([1]);

        ordersAre(NEW_ORDERS);
        await store.refresh();
        await settle();
        expect(store.ids()).toEqual([1, 3]);
        expect(ordersRuns()).toBe(2);

        store.setRegion('APAC');
        await settle();
        expect(store.ids()).toEqual([2, 4]);
        expect(ordersRuns()).toBe(3);

        ordersAre(OLD_ORDERS);
        await store.refresh();
        await settle();
        expect(store.ids()).toEqual([2]);
        expect(ordersRuns()).toBe(4);
      });

      it(`${keepPrevious ? 'holds' : 'drops'} the last rows while the query runs again`, async () => {
        const store = TestBed.inject(OrdersStore);
        await settle();

        ordersAre(NEW_ORDERS);
        await store.refresh();
        TestBed.tick();
        expect(store.orders.isLoading()).toBe(true);
        expect(store.ids()).toEqual(keepPrevious ? [1] : undefined);

        await settle();
        expect(store.orders.isLoading()).toBe(false);
        expect(store.ids()).toEqual([1, 3]);
      });

      it('filters the old rows while the file loads, then the new ones', async () => {
        const store = TestBed.inject(OrdersStore);
        await settle();

        const file = holdOrders();
        const done = store.refresh();
        await file.asked;
        store.setRegion('APAC');
        await settle();
        expect(store.ids()).toEqual([2]);

        file.give(NEW_ORDERS);
        await done;
        await settle();
        expect(store.ids()).toEqual([2, 4]);
      });

      it('runs once when a refresh and a filter change come together', async () => {
        const store = TestBed.inject(OrdersStore);
        await settle();

        ordersAre(NEW_ORDERS);
        await store.refresh();
        store.setRegion('APAC');
        await settle();
        expect(store.ids()).toEqual([2, 4]);
        expect(ordersRuns()).toBe(2);
      });

      it('does not run again for another table, nor for a refresh that failed', async () => {
        const store = TestBed.inject(OrdersStore);
        await settle();
        const rows = store.orders.value();

        await store.refreshCustomers();
        loadOrders = () => Promise.reject(new Error('No network'));
        await expect(store.refresh()).rejects.toMatchObject({
          code: DUCKKIT_ERROR_CODE.REFRESH_FAILED,
        });
        await settle();
        expect(store.orders.status()).toBe('resolved');
        expect(store.orders.value()).toBe(rows);
        expect(ordersRuns()).toBe(1);
      });
    },
  );
});
