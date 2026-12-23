import {
  ApplicationRef,
  Component,
  createEnvironmentInjector,
  EnvironmentInjector,
  inject,
  InjectionToken,
} from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { DuckDB, DuckDBTableFile, sql, sqlResource } from 'ngx-duckkit';
import { provideDuckDBTesting } from './provide-duckdb-testing';

// The first test starts DuckDB, which takes seconds on a busy machine.
vi.setConfig({ testTimeout: 30_000 });

interface Order {
  id: number;
}

/** What the loader of `orders` reads, so that each injector can have rows of its own. */
class Server {
  ids = [1];
  loads = 0;

  async orders(): Promise<DuckDBTableFile> {
    this.loads++;
    return {
      data: new TextEncoder().encode(JSON.stringify(this.ids.map(toOrder))),
      format: 'json',
    };
  }
}

const toOrder = (id: number): Order => ({ id });
const SERVER = new InjectionToken<Server>('SERVER');

// One value for all injectors, as a test suite would share it.
const duckdbTesting = provideDuckDBTesting({
  tables: { orders: () => inject(SERVER).orders() },
});

const allOrders = sql`SELECT id FROM orders ORDER BY id`;
const ordersResource = (injector?: EnvironmentInjector) =>
  sqlResource<Order>(
    ({ sql, table }) => sql`SELECT id FROM ${table('orders')} ORDER BY id`,
    { injector },
  );

@Component({
  selector: 'lib-orders',
  template: `@for (order of orders.value(); track order.id) {
    <li>{{ order.id }}</li>
  }`,
})
class Orders {
  readonly orders = ordersResource();
}

describe('refresh() and table() with provideDuckDBTesting', () => {
  const settle = () => TestBed.inject(ApplicationRef).whenStable();

  describe('in one injector', () => {
    let server: Server;
    let duckdb: DuckDB;

    beforeEach(() => {
      server = new Server();
      TestBed.configureTestingModule({
        providers: [duckdbTesting, { provide: SERVER, useValue: server }],
      });
      duckdb = TestBed.inject(DuckDB);
    });

    it('replaces the rows of the table', async () => {
      expect(await duckdb.query(allOrders)).toEqual([{ id: 1 }]);

      server.ids = [2, 3];
      expect(await duckdb.query(allOrders)).toEqual([{ id: 1 }]);
      await duckdb.refresh('orders');
      expect(await duckdb.query(allOrders)).toEqual([{ id: 2 }, { id: 3 }]);
      expect(server.loads).toBe(2);
    });

    it('updates a component that names the table with table()', async () => {
      const fixture = TestBed.createComponent(Orders);
      const items = () =>
        Array.from(
          (fixture.nativeElement as HTMLElement).querySelectorAll('li'),
          (item) => item.textContent,
        );
      await fixture.whenStable();
      expect(items()).toEqual(['1']);

      server.ids = [1, 2];
      await duckdb.refresh('orders');
      await fixture.whenStable();
      expect(items()).toEqual(['1', '2']);
    });

    it('does not run a resource again that names the table itself', async () => {
      const orders = TestBed.runInInjectionContext(() =>
        sqlResource<Order>(allOrders),
      );
      await settle();

      server.ids = [2];
      await duckdb.refresh('orders');
      await settle();
      expect(orders.value()).toEqual([{ id: 1 }]);
    });

    it('keeps the rows when the loader fails', async () => {
      const orders = TestBed.runInInjectionContext(() => ordersResource());
      await settle();
      const rows = orders.value();

      vi.spyOn(server, 'orders').mockRejectedValueOnce(new Error('No network'));
      await expect(duckdb.refresh('orders')).rejects.toMatchObject({
        code: 'refresh-failed',
      });
      await settle();
      expect(orders.value()).toBe(rows);
      expect(await duckdb.query(allOrders)).toEqual([{ id: 1 }]);
    });

    it('rejects for a table that only init could have made', async () => {
      await expect(duckdb.refresh('customers')).rejects.toMatchObject({
        code: 'unknown-table',
      });
    });
  });

  describe('in two injectors that live at the same time', () => {
    const create = (ids: number[]) => {
      const server = new Server();
      server.ids = ids;
      const injector = createEnvironmentInjector(
        [duckdbTesting, { provide: SERVER, useValue: server }],
        TestBed.inject(EnvironmentInjector),
      );
      const duckdb = injector.get(DuckDB);
      return {
        server,
        injector,
        duckdb,
        query: vi.spyOn(duckdb, 'query'),
        orders: ordersResource(injector),
      };
    };

    it('changes the rows and runs the resources of one only', async () => {
      const one = create([1]);
      const two = create([10]);
      await settle();
      expect(one.orders.value()).toEqual([{ id: 1 }]);
      expect(two.orders.value()).toEqual([{ id: 10 }]);

      one.server.ids = [2];
      two.server.ids = [20];
      await one.duckdb.refresh('orders');
      await settle();
      expect(one.orders.value()).toEqual([{ id: 2 }]);
      expect(one.query).toHaveBeenCalledTimes(2);
      expect(two.orders.value()).toEqual([{ id: 10 }]);
      expect(two.query).toHaveBeenCalledTimes(1);
      expect(two.server.loads).toBe(1);
      expect(await two.duckdb.query(allOrders)).toEqual([{ id: 10 }]);

      await two.duckdb.refresh('orders');
      await settle();
      expect(two.orders.value()).toEqual([{ id: 20 }]);
      expect(one.orders.value()).toEqual([{ id: 2 }]);
      expect(one.query).toHaveBeenCalledTimes(2);
    });

    it('counts the refreshes of each on its own', async () => {
      const one = create([1]);
      const two = create([10]);
      await one.duckdb.refresh('orders');
      await one.duckdb.refresh('orders');
      await two.duckdb.refresh('orders');
      expect(one.duckdb.tableVersion('orders')).toBe(2);
      expect(two.duckdb.tableVersion('orders')).toBe(1);
    });

    it('keeps one working when the other is destroyed', async () => {
      const one = create([1]);
      const two = create([10]);
      await settle();
      one.injector.destroy();

      two.server.ids = [20];
      await two.duckdb.refresh('orders');
      await settle();
      expect(two.orders.value()).toEqual([{ id: 20 }]);
      await expect(one.duckdb.refresh('orders')).rejects.toMatchObject({
        code: 'destroyed',
      });
    });
  });

  it.each(['first', 'second'])(
    'starts from the source again in each test (%s)',
    async () => {
      TestBed.configureTestingModule({
        providers: [
          duckdbTesting,
          { provide: SERVER, useFactory: () => new Server() },
        ],
      });
      const duckdb = TestBed.inject(DuckDB);
      expect(duckdb.tableVersion('orders')).toBe(0);
      expect(await duckdb.query(allOrders)).toEqual([{ id: 1 }]);

      TestBed.inject(SERVER).ids = [2];
      await duckdb.refresh('orders');
      expect(await duckdb.query(allOrders)).toEqual([{ id: 2 }]);
    },
  );
});
