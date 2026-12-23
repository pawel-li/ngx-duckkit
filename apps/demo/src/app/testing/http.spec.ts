import { HttpClient, provideHttpClient } from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting,
} from '@angular/common/http/testing';
import { inject } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { DuckDB, DuckDBInitContext, sql } from 'ngx-duckkit';
import { provideDuckDBTesting } from 'ngx-duckkit/testing';
import { firstValueFrom } from 'rxjs';

/** What docs/guide/loading-data.md shows. */
async function loadOrders({ db, connection }: DuckDBInitContext) {
  const http = inject(HttpClient);
  const json = await firstValueFrom(
    http.get('/api/orders', { responseType: 'text' }),
  );
  await db.registerFileText('orders.json', json);
  await connection.query(
    `CREATE TABLE orders AS FROM read_json('orders.json')`,
  );
}

// The first run downloads DuckDB's JSON reader.
it('loads the orders from the API', async () => {
  TestBed.configureTestingModule({
    providers: [
      provideHttpClient(),
      provideHttpClientTesting(),
      provideDuckDBTesting({ init: loadOrders }),
    ],
  });
  const rows = TestBed.inject(DuckDB).query(sql`FROM orders`);
  const http = TestBed.inject(HttpTestingController);
  // init asks for the orders once DuckDB has started.
  const request = await vi.waitFor(() => http.expectOne('/api/orders'), 30_000);
  request.flush('[{ "id": 1, "region": "EMEA" }]');

  expect(await rows).toEqual([{ id: 1, region: 'EMEA' }]);
}, 60_000);
