import {
  EnvironmentInjector,
  InjectionToken,
  createEnvironmentInjector,
  inject,
} from '@angular/core';
import { TestBed } from '@angular/core/testing';
import type { AsyncDuckDB, AsyncDuckDBConnection } from '@duckdb/duckdb-wasm';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { nodeDuckDB, startBlockingDuckDB } from '../../../testing/node-duckdb';
import { DuckkitError } from '../../core/errors/errors';
import { sql, sqlIdentifier } from '../../core/sql/sql';
import { DuckDB, provideDuckDB } from '../duckdb/duckdb';
import { DuckDBOptions } from '../duckdb/types';
import { DuckDBStartError } from '../errors/errors';
import { formatOf, isEmptyArray } from '../files/files';
import { DuckDBTableFile } from '../files/types';
import { WORKER_FAILURES } from '../instantiate/constants';
import { DuckDBInitContext } from '../instantiate/types';
import { LOOK_LIMIT } from './constants';
import { missingTables } from './tables';

type Blocking = Awaited<ReturnType<typeof startBlockingDuckDB>>;

const file = (
  text: string,
  format: DuckDBTableFile['format'] = 'csv',
): DuckDBTableFile => ({ data: new TextEncoder().encode(text), format });

describe('provideDuckDB({ tables })', () => {
  let blocking: Blocking;

  beforeAll(async () => {
    blocking = await startBlockingDuckDB();
  });

  function setup(options: DuckDBOptions) {
    const { db, calls } = nodeDuckDB(blocking);
    TestBed.configureTestingModule({
      providers: [provideDuckDB({ instantiate: async () => db, ...options })],
    });
    return { duckdb: TestBed.inject(DuckDB), db, calls };
  }

  /** In an injector of its own, to destroy. */
  function setupChild(options: DuckDBOptions) {
    const { db, calls } = nodeDuckDB(blocking);
    const child = createEnvironmentInjector(
      [provideDuckDB({ instantiate: async () => db, ...options })],
      TestBed.inject(EnvironmentInjector),
    );
    return { duckdb: child.get(DuckDB), child, calls };
  }

  afterEach(() => vi.unstubAllGlobals());

  /**
   * Serves `text` at `url`. The Node build has no network, and does not look for a registered
   * file under an `http` name, so this renames the URL in the SQL, and leaves the rest of it.
   * What the page itself asks for, `fetched` answers.
   */
  function serve(
    url: string,
    text: string,
    fetched: typeof fetch = async () => new Response(text),
  ) {
    vi.stubGlobal('fetch', fetched);
    const local = (name: string) => name.replaceAll('://', '-');
    blocking.registerFileBuffer(local(url), new TextEncoder().encode(text));
    const { db } = nodeDuckDB(blocking);
    const connect = db.connect.bind(db);
    db.connect = async () => {
      const connection = await connect();
      const query = connection.query.bind(connection);
      connection.query = (sent: string) => query(local(sent));
      return connection;
    };
    return { instantiate: async () => db };
  }

  it('loads a table from a URL, with the format from its extension', async () => {
    const url = "https://example.com/it's/ducks.CSV?v=1.2#top";
    const { instantiate } = serve(url, 'name,price\nTeal,7.25\nMallard,12.5\n');
    const { duckdb } = setup({ instantiate, tables: { ducks: url } });

    await expect(
      duckdb.query(sql`SELECT * FROM ducks ORDER BY price`),
    ).resolves.toEqual([
      { name: 'Teal', price: 7.25 },
      { name: 'Mallard', price: 12.5 },
    ]);
  });

  it("resolves a relative URL against the page's, as DuckDB takes one for a local file", async () => {
    const { instantiate } = serve(
      new URL('data/ducks.tsv', document.baseURI).href,
      'a\tb\n1\t2\n',
    );
    const { duckdb } = setup({
      instantiate,
      tables: { ducks: 'data/ducks.tsv' },
    });

    await expect(duckdb.query(sql`SELECT * FROM ducks`)).resolves.toEqual([
      { a: 1, b: 2 },
    ]);
  });

  it('takes any table name, and keeps it a name', async () => {
    const name = 'my "ducks"; DROP TABLE x';
    const { duckdb } = setup({
      tables: { [name]: async () => file('a\n1\n') },
    });

    await expect(
      duckdb.query(sql`SELECT * FROM ${sqlIdentifier(name)}`),
    ).resolves.toEqual([{ a: 1 }]);
  });

  it('gets files at the same time, each loader in an injection context, and creates the tables in order', async () => {
    const TEXT = new InjectionToken('TEXT', { factory: () => 'a\n1\n' });
    const arrive: Record<string, () => void> = {};
    const loader = (name: string) => async () => {
      const text = inject(TEXT);
      await new Promise<void>((resolve) => (arrive[name] = resolve));
      return file(text);
    };
    const { duckdb, calls } = setup({
      tables: { one: loader('one'), two: loader('two') },
    });

    const rows = duckdb.query(sql`SELECT one.a + two.a AS n FROM one, two`);
    await vi.waitFor(() => expect(Object.keys(arrive)).toEqual(['one', 'two']));
    arrive['two']();
    arrive['one']();

    await expect(rows).resolves.toEqual([{ n: 2 }]);
    expect(
      calls.queries.flatMap((text) => /TABLE "(\w+)"/.exec(text)?.[1] ?? []),
    ).toEqual(['one', 'two']);
    expect(calls.files.size).toBe(0);
  });

  it('runs init after the tables exist', async () => {
    const { duckdb } = setup({
      tables: { ducks: async () => file('a\n1\n2\n') },
      init: ({ connection }: DuckDBInitContext) =>
        connection.query('CREATE TABLE total AS SELECT sum(a) AS n FROM ducks'),
    });

    await expect(
      duckdb.query(sql`SELECT n::INTEGER AS n FROM total`),
    ).resolves.toEqual([{ n: 3 }]);
  });

  it('fails the start naming the table, and loads everything again on the next query', async () => {
    const first = vi.fn(async () => file('a\n1\n'));
    const second = vi
      .fn(async () => file('a\n2\n'))
      .mockRejectedValueOnce(new Error('offline'));
    const init = vi.fn();
    const { duckdb, calls } = setup({ tables: { first, second }, init });

    const error = await duckdb.query(sql`SELECT 1`).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(DuckDBStartError);
    expect(error).toMatchObject({
      code: 'start-failed',
      message: '[ngx-duckkit] The table "second" did not load: offline',
      cause: new Error('offline'),
    });
    expect(duckdb.error()).toBe(error);
    expect(init).not.toHaveBeenCalled();

    // The database outlived the failed start, and has the first table already.
    await expect(
      duckdb.query(sql`SELECT first.a + second.a AS n FROM first, second`),
    ).resolves.toEqual([{ n: 3 }]);
    expect(duckdb.status()).toBe('ready');
    expect(first).toHaveBeenCalledTimes(2);
    expect(init).toHaveBeenCalledTimes(1);
    expect(calls.files.size).toBe(0);
  });

  it('names the table that DuckDB cannot read, and drops its file', async () => {
    const { duckdb, calls } = setup({
      tables: {
        good: async () => file('a\n1\n'),
        bad: async () => file('a\n1\n'),
      },
      init: () => expect.unreachable(),
    });
    blocking.connect().query('CREATE VIEW bad AS SELECT 1 AS a');

    await expect(duckdb.query(sql`SELECT 1`)).rejects.toMatchObject({
      code: 'start-failed',
      message: expect.stringMatching(/The table "bad" did not load: .*Error/),
    });
    expect(calls.files.size).toBe(0);
  });

  it('fails for an empty file, of which DuckDB would make a table without the columns, and asks for it again', async () => {
    const load = vi
      .fn(async () => file('a\n1\n'))
      .mockResolvedValueOnce(file(''));
    const { duckdb, calls } = setup({ tables: { ducks: load } });

    await expect(duckdb.query(sql`SELECT 1`)).rejects.toMatchObject({
      code: 'start-failed',
      message:
        '[ngx-duckkit] The table "ducks" did not load: the file is empty.',
    });
    expect(calls.queries).toEqual([]);

    await expect(duckdb.query(sql`SELECT * FROM ducks`)).resolves.toEqual([
      { a: 1 },
    ]);
  });

  it('says that an extension did not download, where WebAssembly does not', async () => {
    const { db } = nodeDuckDB(blocking);
    const connect = db.connect.bind(db);
    db.connect = async () =>
      ({
        ...(await connect()),
        query: () =>
          Promise.reject(
            new WebAssembly.RuntimeError('table index is out of bounds'),
          ),
      }) as unknown as Awaited<ReturnType<typeof connect>>;
    const { duckdb } = setup({
      instantiate: async () => db,
      tables: { ducks: async () => file('[{"a": 1}]', 'json') },
    });

    await expect(duckdb.query(sql`SELECT 1`)).rejects.toMatchObject({
      code: 'start-failed',
      message: expect.stringMatching(
        /^\[ngx-duckkit\] The table "ducks" did not load: table index is out of bounds\n\nDuckDB fails like this once one of its extensions did not download/,
      ),
    });
  });

  it('names the table whose URL gives no format, without the query string', async () => {
    const { duckdb } = setup({
      tables: { regions: 'https://example.com/api/regions?key=secret.csv' },
    });

    const error = await duckdb.query(sql`SELECT 1`).catch((e: unknown) => e);
    expect(error).toMatchObject({
      code: 'start-failed',
      message: expect.stringMatching(
        /"regions" did not load: the extension of "https:\/\/example\.com\/api\/regions" is none of csv, .*fromHttp/,
      ),
    });
    expect((error as Error).message).not.toContain('secret');
  });

  it('fails like any other loader when one throws at once, and aborts the rest', async () => {
    const aborted = vi.fn();
    const { duckdb } = setup({
      tables: {
        broken: () => {
          throw new Error('no key');
        },
        slow: ({ signal }) =>
          new Promise(() => signal.addEventListener('abort', aborted)),
      },
    });

    await expect(duckdb.query(sql`SELECT 1`)).rejects.toThrow(
      'The table "broken" did not load: no key',
    );
    expect(aborted).toHaveBeenCalledTimes(1);
  });

  it('supports synchronous DuckDBTableLoader functions', async () => {
    const { duckdb } = setup({
      tables: {
        sync_ducks: () => file('id\n7\n', 'csv'),
      },
    });
    await expect(duckdb.query(sql`FROM sync_ducks`)).resolves.toEqual([
      { id: 7 },
    ]);
  });

  it('stops when its injector is destroyed while the tables load', async () => {
    const aborted = vi.fn();
    const init = vi.fn();
    const { duckdb, child, calls } = setupChild({
      tables: {
        slow: ({ signal }) =>
          new Promise(() => signal.addEventListener('abort', aborted)),
        next: async () => file('a\n1\n'),
      },
      init,
    });
    const pending = duckdb.query(sql`SELECT 1`);
    await vi.waitFor(() => expect(calls.connects).toBe(1));
    await new Promise((resolve) => setTimeout(resolve));

    child.destroy();

    await expect(pending).rejects.toMatchObject({ code: 'destroyed' });
    await vi.waitFor(() => expect(calls.closedConnections).toBe(1));
    expect(aborted).toHaveBeenCalledTimes(1);
    expect(init).not.toHaveBeenCalled();
    expect(calls.queries).toEqual([]);
  });

  it('drops the file and creates no table when destroyed while DuckDB takes the file', async () => {
    const { db, calls } = nodeDuckDB(blocking);
    const register = db.registerFileBuffer.bind(db);
    let taken: () => void = () => undefined;
    db.registerFileBuffer = async (name, data) => {
      await register(name, data);
      await new Promise<void>((resolve) => (taken = resolve));
    };
    const { duckdb, child } = setupChild({
      instantiate: async () => db,
      tables: { ducks: async () => file('a\n1\n') },
    });
    const pending = duckdb.query(sql`SELECT 1`);
    await vi.waitFor(() => expect(calls.files.size).toBe(1));

    child.destroy();
    await expect(pending).rejects.toMatchObject({ code: 'destroyed' });
    taken();

    await vi.waitFor(() => expect(calls.files.size).toBe(0));
    expect(calls.queries).toEqual([]);
  });

  it('fails the start when the worker fails while a table loads, and starts again', async () => {
    const dead = nodeDuckDB(blocking).db;
    dead.registerFileBuffer = () => new Promise(() => undefined);
    const worker = new AbortController();
    WORKER_FAILURES.set(dead, worker);
    const load = vi.fn(async () => file('a\n1\n'));
    const { duckdb } = setup({
      instantiate: vi
        .fn<() => Promise<AsyncDuckDB>>()
        .mockResolvedValueOnce(dead)
        .mockResolvedValue(nodeDuckDB(blocking).db),
      tables: { ducks: load },
    });

    const pending = duckdb.query(sql`SELECT 1`);
    await vi.waitFor(() => expect(load).toHaveBeenCalled());
    const failed = new DuckkitError('worker-failed', 'out of memory');
    worker.abort(failed);

    await expect(pending).rejects.toMatchObject({
      code: 'start-failed',
      message: expect.stringContaining('"ducks"'),
      cause: failed,
    });
    await expect(duckdb.query(sql`SELECT a FROM ducks`)).resolves.toEqual([
      { a: 1 },
    ]);
  });

  describe('looks at the start of a file at a URL', () => {
    const CSV = 'name,price\nTeal,7.25\n';
    const HTML =
      '<!doctype html>\n<html lang="en"><head><title>Ducks</title></head></html>\n';
    const servers: Server[] = [];

    afterEach(() => {
      vi.useRealTimers();
      for (const server of servers.splice(0)) {
        server.closeAllConnections();
        server.close();
      }
    });

    /** A server on this machine, which gives what it was asked for. */
    async function listen(
      answer: (request: IncomingMessage, response: ServerResponse) => void,
    ) {
      const requests: IncomingMessage[] = [];
      const { createServer } = globalThis.process.getBuiltinModule('http');
      const server = createServer((request, response) => {
        requests.push(request);
        answer(request, response);
      });
      servers.push(server);
      await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
      const { port } = server.address() as AddressInfo;
      return { origin: `http://127.0.0.1:${port}`, requests };
    }

    /** Answers with the bytes that a request asks for, as a server that knows ranges does. */
    const send =
      (text: string, type?: string) =>
      ({ headers }: IncomingMessage, response: ServerResponse) => {
        const body = new TextEncoder().encode(text);
        const [, from, to] =
          /^bytes=(\d+)-(\d+)$/.exec(headers.range ?? '') ?? [];
        const part = body.subarray(Number(from), Number(to) + 1);
        response.writeHead(206, {
          ...(type && { 'content-type': type }),
          'content-range': `bytes ${from}-${Number(from) + part.length - 1}/${body.length}`,
        });
        response.end(part);
      };

    it.each([
      ['as text/html', 'text/html; charset=utf-8', HTML],
      ['as text/html, after a comment', 'text/html', `<!-- 1.2 -->\n${HTML}`],
      ['as text/plain', 'text/plain', HTML],
      ['without a type', undefined, '\ufeff\r\n  <HTML>Log in</HTML>'],
    ])(
      'and refuses a web page sent %s, until the file is there',
      async (_, type, page) => {
        let answer = send(page, type);
        const { origin } = await listen((...it) => answer(...it));
        const url = `${origin}/ducks.csv`;
        const { duckdb } = setup({
          ...serve(`${url}?key=secret`, CSV, fetch),
          tables: { ducks: `${url}?key=secret` },
        });

        const error = await duckdb.query(sql`FROM ducks`).catch((e) => e);
        expect(error).toBeInstanceOf(DuckDBStartError);
        expect(error).toMatchObject({
          code: 'start-failed',
          message: `[ngx-duckkit] The table "ducks" did not load: for "${url}", the server answered with a web page (HTML). Many do so for a URL that they do not know, or to have people log in.`,
        });

        answer = send(CSV, 'text/csv');
        await expect(duckdb.query(sql`FROM ducks`)).resolves.toEqual([
          { name: 'Teal', price: 7.25 },
        ]);
      },
    );

    it.each([
      ['sent as text/html, as PHP does', 'text/html; charset=UTF-8', CSV],
      [
        'sent as text/html that has a page in it',
        'text/html',
        `name,price,note\nTeal,7.25,"${HTML.replaceAll('"', '""')}"\n`,
      ],
      [
        'whose first column is named like a tag',
        'text/csv',
        '<b>note</b>,name,price\nx,Teal,7.25\n',
      ],
    ])('and takes a file %s', async (_, type, text) => {
      const { origin } = await listen(send(text, type));
      const url = `${origin}/ducks.csv`;
      const { duckdb } = setup({
        ...serve(url, text, fetch),
        tables: { ducks: url },
      });

      await expect(
        duckdb.query(sql`SELECT name, price FROM ducks`),
      ).resolves.toEqual([{ name: 'Teal', price: 7.25 }]);
    });

    it('of a tsv file as well, and asks for no more than that', async () => {
      const { origin, requests } = await listen(send(HTML));
      const url = `${origin}/ducks.TSV`;
      const { duckdb } = setup({
        ...serve(url, 'a\tb\n', fetch),
        tables: { ducks: url },
      });

      await expect(duckdb.query(sql`FROM ducks`)).rejects.toThrow('web page');
      expect(requests.map(({ headers }) => headers.range)).toEqual([
        'bytes=0-999',
      ]);
    });

    it('but not of one that DuckDB would not take for CSV', async () => {
      const { origin, requests } = await listen(send(HTML));
      const url = `${origin}/ducks.json`;
      const { duckdb } = setup({
        ...serve(url, HTML, fetch),
        tables: { ducks: url },
      });

      await expect(duckdb.query(sql`FROM ducks`)).rejects.toThrow(
        /"ducks" did not load: .*Malformed JSON/,
      );
      expect(requests).toEqual([]);
    });

    it('and leaves the rest of it when the server knows no ranges', async () => {
      const closed = vi.fn();
      const { origin } = await listen((_, response) => {
        response.on('close', () => closed(response.writableFinished));
        response.writeHead(200, { 'content-type': 'text/csv' });
        // The end never comes.
        response.write(CSV);
      });
      const url = `${origin}/ducks.csv`;
      const { duckdb } = setup({
        ...serve(url, CSV, fetch),
        tables: { ducks: url },
      });

      await expect(duckdb.query(sql`FROM ducks`)).resolves.toHaveLength(1);
      await vi.waitFor(() =>
        expect(closed).toHaveBeenCalledExactlyOnceWith(false),
      );
    });

    it.each<[string, Parameters<typeof listen>[0]]>([
      [
        'refuses it',
        (_, response) =>
          response.writeHead(403, { 'content-type': 'text/html' }).end(HTML),
      ],
      ['knows no such range', (_, response) => response.writeHead(416).end()],
      ['closes the connection', ({ socket }) => socket.destroy()],
      [
        'sends nothing',
        (_, response) =>
          response.writeHead(200, { 'content-type': 'text/html' }).end(),
      ],
    ])('and leaves it to DuckDB when the server %s', async (_, answer) => {
      const { origin, requests } = await listen(answer);
      const url = `${origin}/ducks.csv`;
      const { duckdb } = setup({
        ...serve(url, CSV, fetch),
        tables: { ducks: url },
      });

      await expect(duckdb.query(sql`FROM ducks`)).resolves.toHaveLength(1);
      expect(requests).toHaveLength(1);
    });

    it.each<[string, Parameters<typeof listen>[0]]>([
      ['does not answer', () => undefined],
      [
        'sends no byte of it',
        (_, response) =>
          response
            .writeHead(200, { 'content-type': 'text/html' })
            .flushHeaders(),
      ],
    ])('and waits no longer for one that %s', async (_, answer) => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const closed = vi.fn();
      const { origin, requests } = await listen((request, response) => {
        response.on('close', closed);
        answer(request, response);
      });
      const url = `${origin}/ducks.csv`;
      const { duckdb } = setup({
        ...serve(url, CSV, fetch),
        tables: { ducks: url },
      });

      const rows = duckdb.query(sql`FROM ducks`);
      await vi.waitFor(() => expect(requests).toHaveLength(1));
      vi.advanceTimersByTime(LOOK_LIMIT - 1);
      expect(closed).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);

      await expect(rows).resolves.toHaveLength(1);
      await vi.waitFor(() => expect(closed).toHaveBeenCalledTimes(1));
    });

    it('no more once another table has failed', async () => {
      const closed = vi.fn();
      const { origin, requests } = await listen((_, response) =>
        response.on('close', closed),
      );
      const url = `${origin}/ducks.csv`;
      let fail!: (reason: Error) => void;
      const { duckdb } = setup({
        ...serve(url, CSV, fetch),
        tables: {
          broken: () => new Promise((_, reject) => (fail = reject)),
          ducks: url,
        },
      });

      const failed = duckdb.query(sql`SELECT 1`).catch((e: unknown) => e);
      await vi.waitFor(() => expect(requests).toHaveLength(1));
      fail(new Error('no key'));

      expect(await failed).toMatchObject({
        message: '[ngx-duckkit] The table "broken" did not load: no key',
      });
      await vi.waitFor(() => expect(closed).toHaveBeenCalledTimes(1));
    });
  });

  it('loads nothing where DuckDB cannot start, as on the server', async () => {
    vi.stubGlobal('Worker', undefined);
    const load = vi.fn(async () => file('a\n1\n'));
    const { duckdb } = setup({ instantiate: undefined, tables: { a: load } });

    await expect(duckdb.query(sql`SELECT 1`)).rejects.toMatchObject({
      code: 'not-in-browser',
    });
    expect(load).not.toHaveBeenCalled();
  });
});

describe('missingTables', () => {
  let blocking: Blocking;

  // One for each test, as they make tables of their own. Starting takes seconds on a busy machine.
  beforeEach(async () => {
    blocking = await startBlockingDuckDB();
  }, 30_000);

  const missing = async (names: string[], connection: AsyncDuckDBConnection) =>
    [
      ...(await missingTables(
        new Map(names.map((name) => [name, { source: `${name}.csv` }])),
        {
          db: connection.bindings,
          query: (text) => connection.query(text),
        },
      )),
    ].map(([name]) => name);

  it('leaves out the tables and views that exist, in any case, but not those elsewhere', async () => {
    const { db } = nodeDuckDB(blocking);
    const connection = await db.connect();
    await connection.query(`
      CREATE TABLE "Orders" (i INTEGER); CREATE VIEW seen AS SELECT 1 AS i;
      CREATE SCHEMA raw; CREATE TABLE raw.trips (i INTEGER);
      ATTACH ':memory:' AS other; CREATE TABLE other.ponds (i INTEGER)`);
    await expect(
      missing(['orders', 'SEEN', 'trips', 'ponds'], connection),
    ).resolves.toEqual(['trips', 'ponds']);
  });

  it('compares names as DuckDB does, where only A to Z have two cases', async () => {
    const { db } = nodeDuckDB(blocking);
    const connection = await db.connect();
    await connection.query(
      `CREATE TABLE "ΟΔΟΣ" (i INTEGER); CREATE TABLE "Żuraw" (i INTEGER)`,
    );
    // DuckDB takes the last one for a table of its own.
    await expect(
      missing(['ΟΔΟΣ', 'Żuraw', 'żuraw'], connection),
    ).resolves.toEqual(['żuraw']);
  });
});

describe('formatOf', () => {
  it('reads the extension of the path, in any case, and not the query or the hash', () => {
    expect(formatOf('https://example.com/a.b/orders.PARQUET')).toBe('parquet');
    expect(formatOf('orders.ndjson?file=a.csv')).toBe('ndjson');
    expect(formatOf('orders.jsonl#a.csv')).toBe('jsonl');
    expect(formatOf('/data/orders.json')).toBe('json');
  });

  it('throws for any other', () => {
    for (const url of [
      '/api/orders',
      'https://example.com',
      '/v1.2/orders',
      'orders.csv.gz',
      'orders.constructor',
      '',
    ])
      expect(() => formatOf(url)).toThrow(/is none of csv, tsv, parquet, json/);
  });
});

describe('isEmptyArray', () => {
  it.each([
    ['[]', 'json', true],
    ['\n [ \r\n ] ', 'json', true],
    ['[]', 'ndjson', true],
    ['[{}]', 'json', false],
    ['[[]]', 'json', false],
    ['{}', 'json', false],
    ['', 'json', false],
    ['[]', 'csv', false],
  ] as const)('%j as %s: %s', (text, format, expected) => {
    expect(isEmptyArray(file(text, format))).toBe(expected);
  });
});
