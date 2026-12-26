import {
  HttpContext,
  HttpContextToken,
  HttpErrorResponse,
  HttpEventType,
  HttpFeature,
  HttpFeatureKind,
  HttpHeaderResponse,
  HttpHeaders,
  HttpInterceptorFn,
  HttpParams,
  HttpResponse,
  provideHttpClient,
  withInterceptors,
  withXhr,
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
import { IncomingMessage, ServerResponse, createServer } from 'node:http';
import { AddressInfo } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { gzipSync } from 'node:zlib';
import { EMPTY, of } from 'rxjs';
import { nodeDuckDB, startBlockingDuckDB } from '../../../testing/node-duckdb';
import { sql } from '../../core/sql/sql';
import { DuckDB, provideDuckDB } from '../duckdb/duckdb';
import { DownloadProgress } from '../../core/progress/types';
import { incremental } from '../incremental/incremental';
import { DuckDBTables } from '../tables/types';
import { fromHttp } from './from-http';

/** An `ArrayBuffer` of jsdom, which `flush()` checks for. The encoder's is Node's. */
const bytes = (text: string) => {
  const encoded = new TextEncoder().encode(text);
  const buffer = new ArrayBuffer(encoded.length);
  new Uint8Array(buffer).set(encoded);
  return buffer;
};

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

  it('rejects immediately without sending a request when already aborted', async () => {
    const { child, http } = setup({});
    const reason = new Error('already cancelled');
    const controller = new AbortController();
    controller.abort(reason);
    const loader = fromHttp('/api/ducks.csv');
    await expect(
      child.runInContext(() =>
        loader({ signal: controller.signal, refresh: false }),
      ),
    ).rejects.toBe(reason);
    http.verify();
  });

  it('rejects with signal.reason, cancels the request, and cleans up the abort listener', async () => {
    const { child, request } = setup({});
    const controller = new AbortController();
    const remove = vi.spyOn(controller.signal, 'removeEventListener');
    const loader = fromHttp('/api/ducks.csv');
    const reason = new Error('aborted mid-flight');

    const pending = child.runInContext(() =>
      loader({ signal: controller.signal, refresh: false }),
    );
    const req = await request('/api/ducks.csv');
    controller.abort(reason);

    await expect(pending).rejects.toBe(reason);
    expect(req.cancelled).toBe(true);
    expect(remove).toHaveBeenCalledWith('abort', expect.any(Function));
  });

  it('removes the abort listener when the request completes normally', async () => {
    const { child, request } = setup({});
    const controller = new AbortController();
    const remove = vi.spyOn(controller.signal, 'removeEventListener');
    const loader = fromHttp('/api/ducks.csv');

    const pending = child.runInContext(() =>
      loader({ signal: controller.signal, refresh: false }),
    );
    const req = await request('/api/ducks.csv');
    req.flush(bytes('id\n1\n'));

    await expect(pending).resolves.toMatchObject({ format: 'csv' });
    expect(remove).toHaveBeenCalledWith('abort', expect.any(Function));
  });
});

describe('fromHttp with onProgress', () => {
  let blocking: Awaited<ReturnType<typeof startBlockingDuckDB>>;
  let base: string;
  /** The requests whose connection the client closed before the answer ended. */
  const dropped: string[] = [];
  const CSV = `id\n${Array.from({ length: 30_000 }, (_, i) => i).join('\n')}\n`;
  const SIZE = CSV.length;

  /**
   * Answers with a CSV file in three parts. `gzip` compresses it, `chunked` gives no length,
   * `hidden` does not let another origin see all headers, `stall` never ends.
   */
  async function answer(request: IncomingMessage, response: ServerResponse) {
    const query = new URL(request.url ?? '', base).searchParams;
    response.on('close', () => {
      if (!response.writableFinished) dropped.push(request.url ?? '');
    });
    const body = query.has('gzip') ? gzipSync(CSV) : Buffer.from(CSV);
    response.writeHead(Number(query.get('status') ?? 200), {
      'access-control-allow-origin': '*',
      // jsdom knows no `*`, so what a browser would show by it is listed too.
      ...(!query.has('hidden') && {
        'access-control-expose-headers':
          '*, content-encoding, access-control-expose-headers',
      }),
      'content-type': 'text/csv',
      ...(query.has('gzip') && { 'content-encoding': 'gzip' }),
      ...(!query.has('chunked') && { 'content-length': body.length }),
    });
    const part = Math.ceil(body.length / 3);
    for (let start = 0; start < body.length; start += part) {
      response.write(body.subarray(start, start + part));
      // jsdom's XHR tells of progress at most every 50 ms.
      await sleep(60);
      if (query.has('stall')) return;
    }
    response.end();
  }

  const server = createServer((req, res) => void answer(req, res));

  beforeAll(async () => {
    blocking = await startBlockingDuckDB();
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(() => {
    server.closeAllConnections();
    server.close();
  });

  afterEach(() => vi.unstubAllGlobals());

  function setup(
    tables: DuckDBTables,
    ...features: HttpFeature<HttpFeatureKind>[]
  ) {
    const { db, calls } = nodeDuckDB(blocking);
    TestBed.configureTestingModule({
      providers: [provideHttpClient(...features)],
    });
    const child = createEnvironmentInjector(
      [provideDuckDB({ instantiate: async () => db, tables })],
      TestBed.inject(EnvironmentInjector),
    );
    return { duckdb: child.get(DuckDB), child, calls };
  }

  /** A table that keeps what `onProgress` hears. */
  function listening(path: string) {
    const heard: DownloadProgress[] = [];
    const source = fromHttp(`${base}${path}`, {
      format: 'csv',
      onProgress: (progress) => heard.push(progress),
    });
    return { heard, source };
  }

  const count = sql`SELECT count(*)::INTEGER AS n FROM ducks`;

  describe.each([
    ['fetch', []],
    ['XMLHttpRequest', [withXhr()]],
  ])('through %s', (_, features) => {
    it.each([
      ['with a length', '/ducks', SIZE],
      ['compressed', '/ducks?gzip', undefined],
      ['without a length', '/ducks?chunked', undefined],
    ])('tells how far a file %s is', async (_, path, total) => {
      const { heard, source } = listening(path);
      const { duckdb } = setup({ ducks: source }, ...features);

      await expect(duckdb.query(count)).resolves.toEqual([{ n: 30_000 }]);

      const before = heard.slice(0, -1);
      expect(before.length).toBeGreaterThan(1);
      expect(before.map((progress) => progress.total)).toEqual(
        before.map(() => total),
      );
      expect(heard.every(({ loaded }) => loaded <= SIZE)).toBe(true);
      expect(heard.at(-1)).toEqual({ loaded: SIZE, total: SIZE });
    });

    it('ends the request and fails the table when onProgress throws', async () => {
      const path = `/throws-${features.length}?stall`;
      const { duckdb } = setup(
        {
          ducks: fromHttp(`${base}${path}`, {
            format: 'csv',
            onProgress: () => {
              throw new Error('no bar to fill');
            },
          }),
        },
        ...features,
      );

      await expect(duckdb.query(count)).rejects.toThrow(
        'The table "ducks" did not load: no bar to fill',
      );
      await vi.waitFor(() => expect(dropped).toContain(path));
    });

    it('ends the request when the injector is destroyed, and says no more', async () => {
      const path = `/gone-${features.length}?stall`;
      const { heard, source } = listening(path);
      const { duckdb, child } = setup({ ducks: source }, ...features);
      const pending = duckdb.query(count).catch((e: unknown) => e);
      await vi.waitFor(() => expect(heard.length).toBeGreaterThan(0));
      const calls = heard.length;

      child.destroy();

      expect(await pending).toMatchObject({ code: 'destroyed' });
      await vi.waitFor(() => expect(dropped).toContain(path));
      expect(heard).toHaveLength(calls);
    });

    it('says nothing about the body of an error', async () => {
      const { heard, source } = listening('/ducks?status=401');
      const { duckdb } = setup({ ducks: source }, ...features);

      await expect(duckdb.query(count)).rejects.toThrow('401 Unauthorized');
      expect(heard).toEqual([]);
    });
  });

  it('gives no total for another origin that hides headers, one for the own', async () => {
    const hidden = listening('/ducks?hidden');
    await setup({ ducks: hidden.source }).duckdb.query(count);
    expect(hidden.heard[0].total).toBeUndefined();

    TestBed.resetTestingModule();
    vi.stubGlobal('location', new URL(base));
    const own = listening('/ducks?hidden');
    await setup({ ducks: own.source }).duckdb.query(count);
    expect(own.heard[0].total).toBe(SIZE);
  });

  it('calls it in an injection context, also on refresh() and for changes', async () => {
    const NAME = new InjectionToken('NAME', { factory: () => 'bar' });
    const heard: string[] = [];
    const source = (what: string) =>
      fromHttp(`${base}/${what}`, {
        format: 'csv',
        onProgress: ({ loaded, total }) => {
          if (loaded === total) heard.push(`${inject(NAME)} ${what}`);
        },
      });
    const { duckdb } = setup({
      ducks: {
        source: source('all'),
        incremental: incremental({
          version: 'id',
          key: 'id',
          changes: () => source('changes'),
        }),
      },
    });
    /** What has been heard since the last time. */
    const since = () => [...new Set(heard.splice(0))];
    await duckdb.query(count);
    expect(since()).toEqual(['bar all']);
    await duckdb.refresh('ducks');
    expect(since()).toEqual(['bar changes']);
    await duckdb.refresh('ducks', { full: true });
    expect(since()).toEqual(['bar all']);
  });
});

describe('fromHttp and the events of HttpClient', () => {
  let blocking: Awaited<ReturnType<typeof startBlockingDuckDB>>;

  beforeAll(async () => {
    blocking = await startBlockingDuckDB();
  });

  function setup(tables: DuckDBTables, interceptors: HttpInterceptorFn[] = []) {
    const { db } = nodeDuckDB(blocking);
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
    return {
      duckdb: child.get(DuckDB),
      request: (url: string) => vi.waitFor(() => http.expectOne(url)),
    };
  }

  it('asks for none without onProgress', async () => {
    const { duckdb, request } = setup({ ducks: fromHttp('/ducks.csv') });
    void duckdb.query(sql`FROM ducks`).catch(() => undefined);

    const { request: sent } = await request('/ducks.csv');
    expect(sent.reportDownloadProgress).toBe(false);
  });

  it('drops a total once more than that has arrived', async () => {
    const heard: DownloadProgress[] = [];
    const { duckdb, request } = setup({
      ducks: fromHttp('/ducks.csv', {
        onProgress: (progress) => heard.push(progress),
      }),
    });
    const rows = duckdb.query(sql`FROM ducks`);
    const sent = await request('/ducks.csv');
    sent.event(
      new HttpHeaderResponse({ headers: new HttpHeaders(), url: '/ducks.csv' }),
    );
    for (const loaded of [2, 5, 3])
      sent.event({ type: HttpEventType.DownloadProgress, loaded, total: 4 });
    sent.flush(bytes('id\n1\n'));
    await rows.catch(() => undefined);

    expect(heard.slice(0, 3)).toEqual([
      { loaded: 2, total: 4 },
      { loaded: 5, total: undefined },
      { loaded: 3, total: undefined },
    ]);
  });

  it('calls it once for an interceptor that answers by itself', async () => {
    const heard: DownloadProgress[] = [];
    const { duckdb } = setup(
      {
        ducks: fromHttp('ducks.csv', {
          onProgress: (progress) => heard.push(progress),
        }),
      },
      [() => of(new HttpResponse({ body: new ArrayBuffer(0) }))],
    );

    await expect(duckdb.query(sql`FROM ducks`)).rejects.toThrow('is empty');
    expect(heard).toEqual([{ loaded: 0, total: 0 }]);
  });

  it('fails the table when onProgress throws for such an answer', async () => {
    const { duckdb } = setup(
      {
        ducks: fromHttp('ducks.csv', {
          onProgress: () => {
            throw new Error('no bar to fill');
          },
        }),
      },
      [() => of(new HttpResponse({ body: bytes('id\n1\n') }))],
    );

    await expect(duckdb.query(sql`FROM ducks`)).rejects.toThrow(
      'The table "ducks" did not load: no bar to fill',
    );
  });

  it('forwards headers, params, context, withCredentials, and transferCache to HttpClient', async () => {
    const SKIP = new HttpContextToken<boolean>(() => false);
    const context = new HttpContext().set(SKIP, true);
    let seenContext: boolean | undefined;
    const { duckdb, request } = setup(
      {
        ducks: fromHttp('/api/ducks', {
          format: 'json',
          headers: new HttpHeaders({ 'X-Custom': '1' }),
          params: new HttpParams().set('since', '2026-01-01'),
          context,
          withCredentials: true,
          transferCache: { includeHeaders: ['X-Custom'] },
        }),
      },
      [
        (req, next) => {
          seenContext = req.context.get(SKIP);
          return next(req);
        },
      ],
    );

    const rows = duckdb.query(sql`FROM ducks`);
    const req = await request('/api/ducks?since=2026-01-01');
    expect(req.request.headers.get('X-Custom')).toBe('1');
    expect(req.request.withCredentials).toBe(true);
    expect(req.request.transferCache).toEqual({ includeHeaders: ['X-Custom'] });
    expect(seenContext).toBe(true);
    req.flush(bytes('[{"id": 1}]'));
    await expect(rows).resolves.toEqual([{ id: 1 }]);
  });
});
