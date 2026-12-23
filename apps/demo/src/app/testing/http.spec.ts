import { provideHttpClient } from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting,
} from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { DuckDB, fromHttp, sql } from 'ngx-duckkit';
import { provideDuckDBTesting } from 'ngx-duckkit/testing';

/** `fromHttp()` asks for bytes. In jsdom, `flush()` does not take the encoder's own buffer. */
function bytes(text: string): ArrayBuffer {
  const encoded = new TextEncoder().encode(text);
  const buffer = new ArrayBuffer(encoded.length);
  new Uint8Array(buffer).set(encoded);
  return buffer;
}

// The first run downloads DuckDB's JSON reader.
it('loads the orders from the API', async () => {
  TestBed.configureTestingModule({
    providers: [
      provideHttpClient(),
      provideHttpClientTesting(),
      provideDuckDBTesting({
        tables: { orders: fromHttp('/api/orders', { format: 'json' }) },
      }),
    ],
  });
  const rows = TestBed.inject(DuckDB).query(sql`FROM orders`);
  const http = TestBed.inject(HttpTestingController);
  // The request goes out once DuckDB has started.
  const request = await vi.waitFor(() => http.expectOne('/api/orders'), 30_000);
  request.flush(bytes('[{ "id": 1, "region": "EMEA" }]'));

  expect(await rows).toEqual([{ id: 1, region: 'EMEA' }]);
}, 60_000);
