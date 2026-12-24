import { ApplicationRef } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { DuckDB, sql } from 'ngx-duckkit';
import { provideDuckDBTesting } from 'ngx-duckkit/testing';
import { OrdersStore } from './ngrx-store';

const csv = `id,region
1,EMEA
2,APAC`;

it('reads the orders of the region', async () => {
  TestBed.configureTestingModule({
    providers: [
      OrdersStore,
      provideDuckDBTesting({
        init: async ({ db, connection }) => {
          await db.registerFileText('orders.csv', csv);
          await connection.query(
            `CREATE TABLE orders AS FROM 'orders.csv'`,
          );
        },
      }),
    ],
  });
  const appRef = TestBed.inject(ApplicationRef);
  const store = TestBed.inject(OrdersStore);
  await appRef.whenStable();
  expect(store.orders.value()).toEqual([{ id: 1, region: 'EMEA' }]);

  store.setRegion('APAC');
  await appRef.whenStable();
  expect(store.orders.value()).toEqual([{ id: 2, region: 'APAC' }]);

  await TestBed.inject(DuckDB).query(
    sql`INSERT INTO orders VALUES (3, 'APAC')`,
  );
  store.orders.reload();
  await appRef.whenStable();
  expect(store.orders.value()).toHaveLength(2);
});
