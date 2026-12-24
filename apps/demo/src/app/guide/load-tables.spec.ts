import { provideHttpClient } from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting,
} from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { fromHttp } from 'ngx-duckkit';
import { provideDuckDBTesting } from 'ngx-duckkit/testing';
import { LoadTables } from './load-tables';

/**
 * `fromHttp()` asks for bytes. In jsdom, `flush()` does not take
 * the buffer of the encoder itself.
 */
function bytes(text: string): ArrayBuffer {
  const encoded = new TextEncoder().encode(text);
  const buffer = new ArrayBuffer(encoded.length);
  new Uint8Array(buffer).set(encoded);
  return buffer;
}

it('joins the orders with the regions from the API', async () => {
  TestBed.configureTestingModule({
    providers: [
      provideHttpClient(),
      provideHttpClientTesting(),
      provideDuckDBTesting({
        tables: { regions: fromHttp('/api/regions.csv') },
        init: ({ connection }) =>
          connection.query(`
            CREATE TABLE orders AS FROM (VALUES
              ('EMEA', 100), ('EMEA', 40)
            ) t(region, amount)`),
      }),
    ],
  });
  const fixture = TestBed.createComponent(LoadTables);
  const http = TestBed.inject(HttpTestingController);
  // The request goes out once DuckDB has started.
  const request = await vi.waitFor(
    () => http.expectOne('/api/regions.csv'),
    30_000,
  );
  request.flush(bytes('region,manager\nEMEA,Ana'));
  await fixture.whenStable();

  expect(fixture.componentInstance.totals.value()).toEqual([
    { region: 'EMEA', manager: 'Ana', total: 140 },
  ]);
});
