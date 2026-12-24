import {
  HttpErrorResponse,
  HttpInterceptorFn,
  HttpResponse,
  provideHttpClient,
  withInterceptors,
} from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting,
} from '@angular/common/http/testing';
import {
  EnvironmentInjector,
  InjectionToken,
  createEnvironmentInjector,
  inject,
} from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { EMPTY, of } from 'rxjs';
import { nodeDuckDB, startBlockingDuckDB } from '../../../testing/node-duckdb';
import { sql } from '../../core/sql/sql';
import { DuckDB, provideDuckDB } from '../duckdb/duckdb';
import { DuckDBTables } from '../tables/types';
import { fromHttp } from './from-http';

describe('fromHttp', () => {
  let blocking: Awaited<ReturnType<typeof startBlockingDuckDB>>;

  beforeAll(async () => {
    blocking = await startBlockingDuckDB();
  });

  function setup(tables: DuckDBTables, interceptors: HttpInterceptorFn[] = []) {
    const { db, calls } = nodeDuckDB(blocking);
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(withInterceptors(interceptors)),
        provideHttpClientTesting(),
      ],
    });
    const child = createEnvironmentInjector(
      [provideDuckDB({ instantiate: async () => db, tables })],
      TestBed.inject(EnvironmentInjector),
    );
    const http = TestBed.inject(HttpTestingController);
    /** The request for `url`, once it is sent. */
    const request = (url: string) => vi.waitFor(() => http.expectOne(url));
    return { duckdb: child.get(DuckDB), db, child, calls, http, request };
  }

  /** An `ArrayBuffer` of jsdom, which `flush()` checks for. The encoder's is Node's. */
  const bytes = (text: string) => {
    const encoded = new TextEncoder().encode(text);
    const buffer = new ArrayBuffer(encoded.length);
    new Uint8Array(buffer).set(encoded);
    return buffer;
  };

  it('downloads the files at the same time, through the interceptors', async () => {
    const TOKEN = new InjectionToken('TOKEN', { factory: () => 'Bearer duck' });
    const { duckdb, calls, http, request } = setup(
      {
        ducks: fromHttp('/api/ducks', { format: 'csv' }),
        regions: fromHttp('data/regions.csv?v=2'),
        prices: fromHttp('/api/prices.json', { format: 'tsv' }),
      },
      [
        (req, next) =>
          next(req.clone({ setHeaders: { Authorization: inject(TOKEN) } })),
      ],
    );
    const rows = duckdb.query(
      sql`SELECT * FROM ducks JOIN regions USING (id) JOIN prices USING (id) ORDER BY id`,
    );

    // All sent before any is answered.
    const ducks = await request('/api/ducks');
    const regions = await request('data/regions.csv?v=2');
    const prices = await request('/api/prices.json');
    for (const { request } of [ducks, regions, prices]) {
      expect(request.responseType).toBe('arraybuffer');
      expect(request.headers.get('Authorization')).toBe('Bearer duck');
    }
    prices.flush(bytes('id\tprice\n1\t7.25\n2\t12.5\n'));
    regions.flush(bytes('id,region\n1,North\n2,Żuławy\n'));
    ducks.flush(bytes('id,name\n1,Teal\n2,Mallard\n'));

    await expect(rows).resolves.toEqual([
      { id: 1, name: 'Teal', region: 'North', price: 7.25 },
      { id: 2, name: 'Mallard', region: 'Żuławy', price: 12.5 },
    ]);
    expect(calls.files.size).toBe(0);
    http.verify();
  });

  it('names the table whose request fails, cancels the others, and sends all again on the next query', async () => {
    const { duckdb, request } = setup({
      ducks: fromHttp('/api/ducks.csv'),
      regions: fromHttp('/api/regions.csv'),
    });
    const failed = duckdb.query(sql`SELECT 1`).catch((e: unknown) => e);
    const ducks = await request('/api/ducks.csv');
    const regions = await request('/api/regions.csv');
    ducks.flush(bytes(''), { status: 401, statusText: 'Unauthorized' });

    const error = await failed;
    expect(error).toMatchObject({
      name: 'DuckDBStartError',
      code: 'start-failed',
      message: expect.stringMatching(
        /The table "ducks" did not load: .*\/api\/ducks\.csv: 401 Unauthorized/,
      ),
    });
    expect((error as Error).cause).toBeInstanceOf(HttpErrorResponse);
    expect(regions.cancelled).toBe(true);

    const rows = duckdb.query(sql`SELECT * FROM ducks, regions`);
    (await request('/api/ducks.csv')).flush(bytes('a\n1\n'));
    (await request('/api/regions.csv')).flush(bytes('b\n2\n'));
    await expect(rows).resolves.toEqual([{ a: 1, b: 2 }]);
  });

  it('cancels the requests when the injector is destroyed', async () => {
    const { duckdb, child, calls, request } = setup({
      ducks: fromHttp('/api/ducks.csv'),
      regions: fromHttp('/api/regions.csv'),
    });
    const pending = duckdb.query(sql`SELECT 1`);
    const requests = [
      await request('/api/ducks.csv'),
      await request('/api/regions.csv'),
    ];

    child.destroy();

    await expect(pending).rejects.toMatchObject({ code: 'destroyed' });
    await vi.waitFor(() =>
      expect(requests.map(({ cancelled }) => cancelled)).toEqual([true, true]),
    );
    expect(calls.queries).toEqual([]);
  });

  it('sends nothing for a URL that gives no format', async () => {
    const { duckdb, http } = setup({ ducks: fromHttp('/api/ducks') });

    await expect(duckdb.query(sql`SELECT 1`)).rejects.toThrow(
      /The table "ducks" did not load: the extension of "\/api\/ducks"/,
    );
    http.verify();
  });

  it('fails when an interceptor ends the request without a response', async () => {
    const { duckdb } = setup({ ducks: fromHttp('/ducks.csv') }, [() => EMPTY]);

    await expect(duckdb.query(sql`SELECT 1`)).rejects.toThrow(
      /The table "ducks" did not load: the request gave no response/,
    );
  });

  it('takes a response without a body, as a 204 is, for an empty file', async () => {
    const { duckdb, request } = setup({ ducks: fromHttp('/ducks.csv') });
    const failed = duckdb.query(sql`SELECT 1`).catch((e: unknown) => e);

    (await request('/ducks.csv')).flush(null, {
      status: 204,
      statusText: 'No Content',
    });

    expect(await failed).toMatchObject({
      code: 'start-failed',
      message:
        '[ngx-duckkit] The table "ducks" did not load: the file is empty.',
    });
  });

  it.each([
    ['as text/html', 'csv', 'text/html', '<!-- 1.2 -->\n<!doctype html>\n'],
    ['as text/plain', 'csv', 'text/plain', '<!DOCTYPE html>\n<html></html>\n'],
    ['without a type', 'json', undefined, '\n<html lang="en"></html>\n'],
  ] as const)(
    'refuses a web page sent %s, naming the table and the URL, and sends the request again on the next query',
    async (_, format, type, page) => {
      const url = '/api/ducks?key=secret';
      const { duckdb, calls, request } = setup({
        ducks: fromHttp(url, { format }),
      });
      const failed = duckdb.query(sql`FROM ducks`).catch((e: unknown) => e);
      (await request(url)).flush(bytes(page), {
        headers: type ? { 'content-type': type } : {},
      });

      expect(await failed).toMatchObject({
        code: 'start-failed',
        message:
          '[ngx-duckkit] The table "ducks" did not load: for "/api/ducks", the server answered with a web page (HTML). Many do so for a URL that they do not know, or to have people log in.',
      });
      expect(calls.queries).toEqual([]);

      const rows = duckdb.query(sql`FROM ducks`);
      (await request(url)).flush(
        bytes(format === 'csv' ? 'id\n1\n' : '[{"id": 1}]'),
      );
      await expect(rows).resolves.toEqual([{ id: 1 }]);
    },
  );

  it('takes a CSV file sent as text/html, as PHP does', async () => {
    const { duckdb, request } = setup({ ducks: fromHttp('/ducks.csv') });
    const rows = duckdb.query(sql`FROM ducks`);
    (await request('/ducks.csv')).flush(
      bytes('id,note\n1,<!doctype html>\n2,<html>\n'),
      { headers: { 'content-type': 'text/html; charset=UTF-8' } },
    );

    await expect(rows).resolves.toEqual([
      { id: 1, note: '<!doctype html>' },
      { id: 2, note: '<html>' },
    ]);
  });

  it('leaves a response that an interceptor keeps as it was', async () => {
    const kept = new HttpResponse({ body: bytes('id\n1\n') });
    const { duckdb, db } = setup(
      { ducks: fromHttp('ducks.csv'), geese: fromHttp('geese.csv') },
      [() => of(kept)],
    );
    const register = db.registerFileBuffer.bind(db);
    // As the worker's API does, which moves the bytes and leaves none here.
    vi.spyOn(db, 'registerFileBuffer').mockImplementation((name, data) =>
      register(name, structuredClone(data, { transfer: [data.buffer] })),
    );

    await expect(
      duckdb.query(sql`FROM ducks UNION ALL FROM geese`),
    ).resolves.toEqual([{ id: 1 }, { id: 1 }]);
    expect(kept.body?.byteLength).toBe(5);
  });
});
