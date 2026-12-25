import { HttpErrorResponse, provideHttpClient } from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting,
} from '@angular/common/http/testing';
import {
  EnvironmentInjector,
  InjectionToken,
  computed,
  createEnvironmentInjector,
  inject,
} from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { nodeDuckDB, startBlockingDuckDB } from '../../../testing/node-duckdb';
import { DuckkitError } from '../../core/errors/errors';
import { sql, sqlIdentifier, toSqlQuery } from '../../core/sql/sql';
import { SqlQueryError } from '../errors/errors';
import { DuckDBTableFile } from '../files/types';
import { fromHttp } from '../from-http/from-http';
import { WORKER_FAILURES } from '../instantiate/constants';
import { DuckDBInitContext } from '../instantiate/types';
import { DuckDBTableLoader } from '../tables/types';
import { DuckDB, provideDuckDB } from './duckdb';
import { DuckDBOptions } from './types';

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason: unknown) => void;
}

function defer<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((onResolve, onReject) => {
    resolve = onResolve;
    reject = onReject;
  });
  return { promise, resolve, reject };
}

const encode = (text: string) => new TextEncoder().encode(text);

const file = (
  text: string,
  format: DuckDBTableFile['format'] = 'csv',
): DuckDBTableFile => ({ data: encode(text), format });

/** A CSV file with the column `a` and one row. */
const one = (a: number) => file(`a\n${a}\n`);

/** A CSV file that DuckDB rejects, as its é is not in UTF-8. */
const broken = (): DuckDBTableFile => ({
  data: Uint8Array.from('a,b\n1,x\n2,\xe9\n', (it) => it.charCodeAt(0)),
  format: 'csv',
});

/** Written by `COPY (SELECT 1::INTEGER AS a) TO 'a.parquet'`, and the same with 2. */
const PARQUET = [
  'UEFSMRUAFRQVGCwVAhUAFQYVBgAACiQCAAAAAgEBAAAAFQIZLDUAGA1kdWNrZGJfc2NoZW1hFQIAFQIlAhgBYSUiABYCGRwZHCYAHBUCGRUAGRgBYRUCFgIWNhY6Jgg8GAQBAAAAGAQBAAAAFgAoBAEAAAAYBAEAAAAREQAAABY2FgImCBY6ACgoRHVja0RCIHZlcnNpb24gdjEuNS40IChidWlsZCAwOGUzNGM0NDdiKRkcHAAAAJcAAABQQVIx',
  'UEFSMRUAFRQVGCwVAhUAFQYVBgAACiQCAAAAAgECAAAAFQIZLDUAGA1kdWNrZGJfc2NoZW1hFQIAFQIlAhgBYSUiABYCGRwZHCYAHBUCGRUAGRgBYRUCFgIWNhY6Jgg8GAQCAAAAGAQCAAAAFgAoBAIAAAAYBAIAAAAREQAAABY2FgImCBY6ACgoRHVja0RCIHZlcnNpb24gdjEuNS40IChidWlsZCAwOGUzNGM0NDdiKRkcHAAAAJcAAABQQVIx',
];

/** Lets everything run that waits for nothing but promises that have settled. */
const settle = () => new Promise<void>((resolve) => setTimeout(resolve));

/** A loader that gives `first` when DuckDB starts, and then whatever `next` does. */
const startsWith = (first: DuckDBTableFile, next: DuckDBTableLoader) =>
  vi.fn(next).mockImplementationOnce(async () => first);

/** A loader that gives `first` when DuckDB starts. The test settles each later download. */
function manual(first: DuckDBTableFile) {
  const downloads: (Deferred<DuckDBTableFile> & { signal: AbortSignal })[] = [];
  const load = startsWith(first, ({ signal }) => {
    const download = { ...defer<DuckDBTableFile>(), signal };
    downloads.push(download);
    return download.promise;
  });
  /** The downloads, once there are `count`, in the order of the calls to `refresh()`. */
  const started = (count: number) =>
    vi.waitFor(() => {
      expect(downloads).toHaveLength(count);
      return downloads;
    });
  return { load, started };
}

const CREATE = /^CREATE OR REPLACE TABLE/;

describe('DuckDB.refresh()', () => {
  let blocking: Awaited<ReturnType<typeof startBlockingDuckDB>>;

  beforeAll(async () => {
    blocking = await startBlockingDuckDB();
  });

  /** The Node build does not look for a registered file under an `http` name. */
  const local = (text: string) => text.replaceAll('://', '-');

  const served = new Map<string, Uint8Array<ArrayBuffer>>();
  const fetched = vi.fn<typeof fetch>(async (url) => {
    const body = served.get(String(url));
    return new Response(body, { status: body ? 200 : 404 });
  });

  beforeEach(() => {
    served.clear();
    fetched.mockClear();
    vi.stubGlobal('fetch', fetched);
  });
  afterEach(() => vi.unstubAllGlobals());

  /**
   * Serves `content` at `url`, in place of what was there. DuckDB goes on reading the first, as
   * in the browser, where it downloads a URL only once.
   */
  function serve(url: string, content: string | Uint8Array) {
    const body = Uint8Array.from(
      typeof content === 'string' ? encode(content) : content,
    );
    if (!served.has(url)) blocking.registerFileBuffer(local(url), body.slice());
    served.set(url, body);
  }

  /** A database that reads what `serve()` serves, and can hold a query back. */
  function newEngine() {
    const { db, calls } = nodeDuckDB(blocking);
    const holds: {
      pattern: RegExp;
      sent: Deferred<void>;
      open: Deferred<void>;
    }[] = [];
    const connect = db.connect.bind(db);
    db.connect = async () => {
      const connection = await connect();
      const query = connection.query.bind(connection);
      connection.query = async (text: string) => {
        const index = holds.findIndex(({ pattern }) => pattern.test(text));
        if (index >= 0) {
          const [{ sent, open }] = holds.splice(index, 1);
          sent.resolve();
          await open.promise;
        }
        return query(local(text));
      };
      return connection;
    };
    /** Holds the next query that matches back, from when it is `sent` until `release()`. */
    const hold = (pattern: RegExp) => {
      const held = { pattern, sent: defer<void>(), open: defer<void>() };
      holds.push(held);
      return { sent: held.sent.promise, release: () => held.open.resolve() };
    };
    return { db, calls, hold };
  }

  /** In an injector of its own, to destroy. Each start takes the next of `engines`. */
  function setup(options: DuckDBOptions, engines = [newEngine()]) {
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
    const [engine] = engines;
    const rest = [...engines];
    const instantiate = vi.fn(async () => (rest.shift() ?? engine).db);
    const child = createEnvironmentInjector(
      [provideDuckDB({ instantiate, ...options })],
      TestBed.inject(EnvironmentInjector),
    );
    const duckdb = child.get(DuckDB);
    const rows = (table = 'ducks') =>
      duckdb.query(sql`SELECT * FROM ${sqlIdentifier(table)}`);
    const { calls, hold } = engine;
    return { duckdb, child, instantiate, rows, calls, hold };
  }

  /** A worker that the test makes fail, and the engine that takes over. */
  function failingWorker() {
    const engines = [newEngine(), newEngine()];
    const worker = new AbortController();
    WORKER_FAILURES.set(engines[0].db, worker);
    const failed = new DuckkitError('worker-failed', 'out of memory');
    return { engines, failed, fail: () => worker.abort(failed) };
  }

  const caught = (promise: Promise<unknown>) =>
    promise.then(
      () => expect.unreachable('It did not reject.'),
      (error: unknown) => error as DuckkitError,
    );

  describe('replaces the table', () => {
    it('with the new rows of a loader, in place of the old ones', async () => {
      const load = startsWith(file('a\n1\n2\n'), async () => file('a\n2\n3\n'));
      const { duckdb, rows, calls } = setup({ tables: { ducks: load } });
      await expect(rows()).resolves.toEqual([{ a: 1 }, { a: 2 }]);

      await expect(duckdb.refresh('ducks')).resolves.toBeUndefined();

      await expect(rows()).resolves.toEqual([{ a: 2 }, { a: 3 }]);
      expect(load).toHaveBeenCalledTimes(2);
      expect(calls.files.size).toBe(0);
    });

    it('each time it is called', async () => {
      let a = 0;
      const { duckdb, rows, calls } = setup({
        tables: { ducks: async () => one(a++) },
      });
      await expect(rows()).resolves.toEqual([{ a: 0 }]);
      for (const next of [1, 2, 3]) {
        await duckdb.refresh('ducks');
        await expect(rows()).resolves.toEqual([{ a: next }]);
      }
      expect(calls.files.size).toBe(0);
    });

    it('with a new response of fromHttp()', async () => {
      const { duckdb, rows } = setup({
        tables: { ducks: fromHttp('/api/ducks', { format: 'csv' }) },
      });
      const http = TestBed.inject(HttpTestingController);
      const caches: unknown[] = [];
      // An ArrayBuffer of jsdom, which flush() checks for.
      const respond = async (text: string) => {
        const request = await vi.waitFor(() => http.expectOne('/api/ducks'));
        caches.push(request.request.cache);
        const buffer = new ArrayBuffer(text.length);
        new Uint8Array(buffer).set(encode(text));
        request.flush(buffer);
      };
      const before = rows();
      await respond('a\n1\n');
      await expect(before).resolves.toEqual([{ a: 1 }]);

      const refreshed = duckdb.refresh('ducks');
      await respond('a\n2\n');
      await refreshed;

      await expect(rows()).resolves.toEqual([{ a: 2 }]);
      http.verify();
      // The browser's cache may answer the first, but not the refresh.
      expect(caches[0]).not.toBe('no-cache');
      expect(caches[1]).toBe('no-cache');
    });

    it('with what its URL serves now', async () => {
      const url = "https://example.com/it's/refreshed.csv?v=1";
      serve(url, 'a\n1\n');
      const { duckdb, rows, calls } = setup({ tables: { ducks: url } });
      await expect(rows()).resolves.toEqual([{ a: 1 }]);

      serve(url, 'a\n2\n');
      await duckdb.refresh('ducks');

      await expect(rows()).resolves.toEqual([{ a: 2 }]);
      expect(calls.files.size).toBe(0);
      // Not a copy that the browser's cache has.
      expect(fetched).toHaveBeenLastCalledWith(
        url,
        expect.objectContaining({ cache: 'no-cache' }),
      );
    });

    it("with what a relative URL serves now, resolved against the page's", async () => {
      const url = new URL('data/refreshed.csv', document.baseURI).href;
      serve(url, 'a\n1\n');
      const { duckdb, rows } = setup({
        tables: { ducks: 'data/refreshed.csv' },
      });
      await expect(rows()).resolves.toEqual([{ a: 1 }]);

      serve(url, 'a\n2\n');
      await duckdb.refresh('ducks');

      await expect(rows()).resolves.toEqual([{ a: 2 }]);
    });

    it('also when the columns and their types changed', async () => {
      const { duckdb, rows } = setup({
        tables: {
          ducks: startsWith(file('a,b\n1,x\n'), async () =>
            file('b,name\n7,Teal\n'),
          ),
        },
      });
      await expect(rows()).resolves.toEqual([{ a: 1, b: 'x' }]);

      await duckdb.refresh('ducks');

      await expect(rows()).resolves.toEqual([{ b: 7, name: 'Teal' }]);
    });

    it('and lets whole numbers become fractions, and an empty column numbers', async () => {
      const { duckdb, rows } = setup({
        tables: {
          ducks: startsWith(file('a,b\n1,\n'), async () =>
            file('a,b\n1.5,2\n'),
          ),
        },
      });
      await rows();
      await duckdb.refresh('ducks');
      await expect(rows()).resolves.toEqual([{ a: 1.5, b: 2 }]);
    });

    it.each([
      ['a CSV file with only a header', 'csv', 'a,day,name\n'],
      ['a column without values', 'csv', 'name,Day,a\nTeal,,\n'],
      ['an empty JSON list', 'json', ' [ ]\n'],
      [
        'a JSON file with only null',
        'json',
        '[{"a":null,"day":null,"name":null}]',
      ],
    ] as const)('and keeps the types, for %s', async (_, format, text) => {
      const { duckdb, rows } = setup({
        tables: {
          ducks: startsWith(file('a,day,name\n1,2024-01-15,Teal\n'), async () =>
            file(text, format),
          ),
        },
      });
      const types = async () =>
        Object.fromEntries(
          (await duckdb.query(toSqlQuery('DESCRIBE ducks'))).map((row) => [
            String(row['column_name']).toLowerCase(),
            row['column_type'],
          ]),
        );
      await rows();
      const before = await types();
      expect(before).toEqual({ a: 'BIGINT', day: 'DATE', name: 'VARCHAR' });

      await duckdb.refresh('ducks');

      await expect(types()).resolves.toMatchObject({
        a: 'BIGINT',
        day: 'DATE',
      });
      await expect(
        duckdb.query(sql`SELECT sum(a) AS total FROM ducks`),
      ).resolves.toEqual([{ total: null }]);
      expect(duckdb.tableVersion('ducks')).toBe(1);
    });

    it('and lets a column of text have only digits for once', async () => {
      const names = ['7', 'Teal', '8', '8a'];
      const { duckdb, rows } = setup({
        tables: {
          ducks: startsWith(file('name\nMallard\n'), async () =>
            file(`name\n${names.shift()}\n`),
          ),
        },
      });
      await rows();
      for (const name of [7, 'Teal', 8, '8a']) {
        await duckdb.refresh('ducks');
        await expect(rows()).resolves.toEqual([{ name }]);
      }
    });

    it('with no rows, when the file has only a header', async () => {
      const { duckdb, rows } = setup({
        tables: { ducks: startsWith(one(1), async () => file('a\n')) },
      });
      await expect(rows()).resolves.toEqual([{ a: 1 }]);
      await duckdb.refresh('ducks');
      await expect(rows()).resolves.toEqual([]);
    });

    it.each(['[]', ' [\n]\n'])(
      'with no rows and the columns it had, when the JSON is %j',
      async (none) => {
        const teal = () => file('[{"name": "Teal", "price": 7.5}]', 'json');
        const answers = [teal(), file(none, 'json'), teal()];
        const { duckdb } = setup({
          tables: { stocked: async () => answers.shift() ?? teal() },
        });
        // DuckDB would make a table of it with one column, "json".
        const stocked = () =>
          duckdb.query(sql`SELECT name, price FROM stocked WHERE price > 7`);
        await expect(stocked()).resolves.toEqual([
          { name: 'Teal', price: 7.5 },
        ]);

        await duckdb.refresh('stocked');
        await expect(stocked()).resolves.toEqual([]);
        expect(duckdb.tableVersion('stocked')).toBe(1);

        await duckdb.refresh('stocked');
        await expect(stocked()).resolves.toEqual([
          { name: 'Teal', price: 7.5 },
        ]);
      },
    );

    it.each([
      ['csv', (a: number) => `a,b\n${a},x\n`],
      ['tsv', (a: number) => `a\tb\n${a}\tx\n`],
      ['json', (a: number) => `[{"a": ${a}, "b": "x"}]`],
      ['jsonl', (a: number) => `{"a": ${a}, "b": "x"}\n`],
      ['ndjson', (a: number) => `{"a": ${a}, "b": "x"}\n`],
    ] as const)('from a %s file', async (format, text) => {
      const { duckdb, rows } = setup({
        tables: {
          ducks: startsWith(file(text(1), format), async () =>
            file(text(2), format),
          ),
        },
      });
      // Text, as DuckDB reads a number in JSON as a BIGINT.
      const values = async () =>
        (await rows()).map((row) => `${row['a']} ${row['b']}`);
      await expect(values()).resolves.toEqual(['1 x']);
      await duckdb.refresh('ducks');
      await expect(values()).resolves.toEqual(['2 x']);
    });

    it('from a parquet file', async () => {
      const parquet = (base64: string): DuckDBTableFile => ({
        data: Uint8Array.from(atob(base64), (it) => it.charCodeAt(0)),
        format: 'parquet',
      });
      const { duckdb, rows } = setup({
        tables: {
          ducks: startsWith(parquet(PARQUET[0]), async () =>
            parquet(PARQUET[1]),
          ),
        },
      });
      await expect(rows()).resolves.toEqual([{ a: 1 }]);
      await duckdb.refresh('ducks');
      await expect(rows()).resolves.toEqual([{ a: 2 }]);
    });

    it('from a file in another format than before', async () => {
      const { duckdb, rows } = setup({
        tables: {
          ducks: startsWith(one(1), async () => file('[{"b": "x"}]', 'json')),
        },
      });
      await expect(rows()).resolves.toEqual([{ a: 1 }]);
      await duckdb.refresh('ducks');
      await expect(rows()).resolves.toEqual([{ b: 'x' }]);
    });

    it.each([
      'my "ducks"; DROP TABLE x',
      "it's a table",
      ' spaces around ',
      'żółte kaczki 🦆',
      'select',
      'main.ducks',
    ])('named %j, and keeps it a name', async (name) => {
      const { duckdb, rows } = setup({
        tables: { [name]: startsWith(one(1), async () => one(2)) },
      });
      await expect(rows(name)).resolves.toEqual([{ a: 1 }]);
      await duckdb.refresh(name);
      await expect(rows(name)).resolves.toEqual([{ a: 2 }]);
    });

    it('that a query names in another case', async () => {
      const { duckdb, rows } = setup({
        tables: { MixedCase: startsWith(one(1), async () => one(2)) },
      });
      await expect(rows('mixedcase')).resolves.toEqual([{ a: 1 }]);
      await duckdb.refresh('MixedCase');
      await expect(rows('mixedcase')).resolves.toEqual([{ a: 2 }]);
      await expect(rows('MIXEDCASE')).resolves.toEqual([{ a: 2 }]);
    });

    it('and no other: neither one of `tables` nor one that init made from it', async () => {
      const ponds = vi.fn(async () => one(10));
      const init = vi.fn(({ connection }: DuckDBInitContext) =>
        connection.query('CREATE OR REPLACE TABLE derived AS FROM ducks'),
      );
      const { duckdb, rows } = setup({
        tables: { ducks: startsWith(one(1), async () => one(2)), ponds },
        init,
      });
      await expect(rows('derived')).resolves.toEqual([{ a: 1 }]);

      await duckdb.refresh('ducks');

      await expect(rows('ducks')).resolves.toEqual([{ a: 2 }]);
      await expect(rows('derived')).resolves.toEqual([{ a: 1 }]);
      await expect(rows('ponds')).resolves.toEqual([{ a: 10 }]);
      expect(ponds).toHaveBeenCalledTimes(1);
      expect(init).toHaveBeenCalledTimes(1);
    });

    it('that tables loaded, also after init chose another schema with USE', async () => {
      const { duckdb } = setup(
        {
          tables: { housed: startsWith(one(1), async () => one(2)) },
          init: ({ connection }) =>
            connection.query('CREATE SCHEMA house; USE house'),
        },
        [newEngine()],
      );
      const housed = () => duckdb.query(sql`SELECT a FROM main.housed`);
      await expect(housed()).resolves.toEqual([{ a: 1 }]);
      await duckdb.refresh('housed');
      await expect(housed()).resolves.toEqual([{ a: 2 }]);
    });

    it('that tables loaded, also after a query chose another schema with USE', async () => {
      const { duckdb } = setup(
        { tables: { stabled: startsWith(one(1), async () => one(2)) } },
        [newEngine()],
      );
      const stabled = () => duckdb.query(sql`SELECT a FROM main.stabled`);
      await expect(stabled()).resolves.toEqual([{ a: 1 }]);
      await duckdb.query(sql`CREATE SCHEMA barn`);
      await duckdb.query(sql`USE barn`);
      await duckdb.refresh('stabled');
      await expect(stabled()).resolves.toEqual([{ a: 2 }]);
      await expect(
        duckdb.query(sql`FROM duckdb_tables() WHERE schema_name = 'barn'`),
      ).resolves.toEqual([]);
    });
  });

  describe('before the first query', () => {
    it('starts DuckDB, and leaves the newest rows', async () => {
      let a = 0;
      const { duckdb, rows, instantiate } = setup({
        tables: { ducks: async () => one(++a) },
      });
      expect(duckdb.status()).toBe('idle');

      await duckdb.refresh('ducks');

      expect(duckdb.status()).toBe('ready');
      expect(instantiate).toHaveBeenCalledTimes(1);
      await expect(rows()).resolves.toEqual([{ a }]);
    });

    it('loads its table once, past any cache, and the others as always', async () => {
      const load = vi.fn<DuckDBTableLoader>(async () => one(1));
      const other = vi.fn<DuckDBTableLoader>(async () => one(2));
      const { duckdb, rows } = setup({ tables: { ducks: load, geese: other } });

      await duckdb.refresh('ducks');

      expect(load.mock.calls.map(([{ refresh }]) => refresh)).toEqual([true]);
      expect(other.mock.calls.map(([{ refresh }]) => refresh)).toEqual([false]);
      await expect(rows()).resolves.toEqual([{ a: 1 }]);
      // From now on it loads the table again.
      await duckdb.refresh('ducks');
      expect(load).toHaveBeenCalledTimes(2);
    });

    it('downloads a URL once, and asks the server for it', async () => {
      const url = 'https://example.com/first.csv';
      serve(url, 'a\n1\n');
      const { duckdb, rows } = setup({ tables: { ducks: url } });

      await duckdb.refresh('ducks');

      expect(fetched.mock.calls).toEqual([
        [url, expect.objectContaining({ cache: 'no-cache' })],
      ]);
      await expect(rows()).resolves.toEqual([{ a: 1 }]);
    });

    it('loads it again when a query has started DuckDB, whose rows may be older', async () => {
      let a = 0;
      const load = vi.fn(async () => one(++a));
      const { duckdb, rows } = setup({ tables: { ducks: load } });

      const query = rows();
      await duckdb.refresh('ducks');

      await query;
      expect(load).toHaveBeenCalledTimes(2);
      await expect(rows()).resolves.toEqual([{ a: 2 }]);
    });

    it('has what shows the table follow after a worker failed, with one load', async () => {
      let a = 0;
      const load = vi.fn(async () => one(++a));
      const { engines, fail } = failingWorker();
      const { duckdb, rows } = setup({ tables: { ducks: load } }, engines);
      await rows();
      const before = duckdb.tableVersion('ducks');
      fail();

      await duckdb.refresh('ducks');

      expect(load).toHaveBeenCalledTimes(2);
      expect(duckdb.tableVersion('ducks')).toBe(before + 1);
      await expect(rows()).resolves.toEqual([{ a: 2 }]);
    });

    it('rejects as a query does when DuckDB does not start, and works once it does', async () => {
      let a = 0;
      const load = vi
        .fn(async () => one(++a))
        .mockRejectedValueOnce(new Error('offline'));
      const { duckdb, rows } = setup({ tables: { ducks: load } });

      const error = await caught(duckdb.refresh('ducks'));
      expect(error).toMatchObject({
        code: 'start-failed',
        message: '[ngx-duckkit] The table "ducks" did not load: offline',
      });
      expect(duckdb.error()).toBe(error);
      expect(duckdb.tableVersion('ducks')).toBe(0);

      await duckdb.refresh('ducks');
      expect(duckdb.status()).toBe('ready');
      await expect(rows()).resolves.toEqual([{ a }]);
    });
  });

  describe('for a name that is not in `tables`', () => {
    it.each([
      'geese',
      '',
      'toString',
      'constructor',
      'hasOwnProperty',
      '__proto__',
    ])('rejects %j, and starts no database', async (name) => {
      const load = vi.fn(async () => one(1));
      const { duckdb, instantiate } = setup({ tables: { ducks: load } });

      const error = await caught(duckdb.refresh(name));

      expect(error).toBeInstanceOf(DuckkitError);
      expect(error.code).toBe('unknown-table');
      expect(error.message).toContain(`"${name}"`);
      expect(instantiate).not.toHaveBeenCalled();
      expect(load).not.toHaveBeenCalled();
      expect(duckdb.status()).toBe('idle');
    });

    it.each(['ducks', 'toString', '__proto__'])(
      'rejects %j without the tables option, and starts no database',
      async (name) => {
        const { duckdb, instantiate } = setup({});
        await expect(duckdb.refresh(name)).rejects.toMatchObject({
          code: 'unknown-table',
        });
        expect(instantiate).not.toHaveBeenCalled();
        expect(duckdb.status()).toBe('idle');
      },
    );

    it('rejects a table that only init made, and leaves it', async () => {
      const { duckdb, rows } = setup({
        tables: { ducks: async () => one(1) },
        init: ({ connection }) =>
          connection.query('CREATE OR REPLACE TABLE own AS SELECT 5 AS a'),
      });
      await expect(rows('own')).resolves.toEqual([{ a: 5 }]);
      await expect(duckdb.refresh('own')).rejects.toMatchObject({
        code: 'unknown-table',
      });
      await expect(rows('own')).resolves.toEqual([{ a: 5 }]);
    });

    it('takes the name as `tables` spells it', async () => {
      const { duckdb } = setup({ tables: { Ducks: async () => one(1) } });
      await expect(duckdb.refresh('ducks')).rejects.toMatchObject({
        code: 'unknown-table',
      });
    });
  });

  describe('when the table cannot be loaded again', () => {
    const offline = new Error('offline');
    const failures: [string, DuckDBTableLoader, string | RegExp][] = [
      ['a loader rejects', () => Promise.reject(offline), 'offline'],
      [
        'a loader throws at once',
        () => {
          throw offline;
        },
        'offline',
      ],
      [
        'a loader rejects with text',
        () => Promise.reject('no luck'),
        'no luck',
      ],
      ['a CSV file is not in UTF-8', async () => broken(), /\w Error: /],
      [
        'a JSON file is cut off',
        async () => file('[{"a": 1}, {"a":', 'json'),
        /\w Error: /,
      ],
      [
        'a parquet file is something else',
        async () => file('<html>Please sign in</html>', 'parquet'),
        /\w Error: /,
      ],
      [
        'a loader gives no file',
        async () => undefined as unknown as DuckDBTableFile,
        /\w/,
      ],
    ];

    it.each(failures)(
      'as %s, it names the table and keeps its rows, and a retry works',
      async (_, fail, reason) => {
        const load = startsWith(one(1), async () => one(2));
        const { duckdb, rows, calls } = setup({ tables: { ducks: load } });
        await expect(rows()).resolves.toEqual([{ a: 1 }]);
        load.mockImplementationOnce(fail);

        const error = await caught(duckdb.refresh('ducks'));

        expect(error).toBeInstanceOf(DuckkitError);
        expect(error.code).toBe('refresh-failed');
        const start = '[ngx-duckkit] The table "ducks" did not refresh: ';
        expect(error.message.slice(0, start.length)).toBe(start);
        expect(error.message.slice(start.length)).toMatch(reason);
        expect(error.message).not.toMatch(/exception_type|\[object/);
        expect(error.cause).toBeDefined();

        expect(calls.files.size).toBe(0);
        expect(duckdb.status()).toBe('ready');
        expect(duckdb.error()).toBeUndefined();
        expect(duckdb.tableVersion('ducks')).toBe(0);
        await expect(rows()).resolves.toEqual([{ a: 1 }]);

        await duckdb.refresh('ducks');
        await expect(rows()).resolves.toEqual([{ a: 2 }]);
        expect(duckdb.tableVersion('ducks')).toBe(1);
        expect(calls.files.size).toBe(0);
      },
    );

    it.each([
      ['csv', 'a,b\nn/a,2\n3,4\n', /'n\/a'/],
      ['json', '[{"a": "n/a", "b": 2}, {"a": 3, "b": 4}]', /n\/a/],
      ['json', '[{"a": "7.5", "b": 2}]', /whole numbers, and now also 7\.5/],
    ] as const)(
      'keeps the rows when a value of a %s file does not fit the type: %s',
      async (format, text, reason) => {
        const { duckdb, rows } = setup({
          tables: {
            ducks: startsWith(file('a,b\n1,2\n'), async () =>
              file(text, format),
            ),
          },
        });
        await rows();
        await expect(duckdb.refresh('ducks')).rejects.toMatchObject({
          code: 'refresh-failed',
          message: expect.stringMatching(reason),
        });
        await expect(rows()).resolves.toEqual([{ a: 1, b: 2 }]);
      },
    );

    it('keeps the rows when the file is empty, as when a loader gives the same array twice', async () => {
      const same = one(1);
      TestBed.configureTestingModule({
        providers: [
          provideDuckDB({
            instantiate: async () => {
              const { db } = nodeDuckDB(blocking);
              const register = db.registerFileBuffer.bind(db);
              // As a real worker does: the bytes move there.
              db.registerFileBuffer = (name, buffer) =>
                register(
                  name,
                  structuredClone(buffer, { transfer: [buffer.buffer] }),
                );
              return db;
            },
            tables: { reused: async () => same },
          }),
        ],
      });
      const duckdb = TestBed.inject(DuckDB);
      await duckdb.query(sql`SELECT 1`);

      await expect(duckdb.refresh('reused')).rejects.toMatchObject({
        code: 'refresh-failed',
        message:
          '[ngx-duckkit] The table "reused" did not refresh: the file is empty.',
      });
      await expect(duckdb.query(sql`SELECT * FROM reused`)).resolves.toEqual([
        { a: 1 },
      ]);
    });

    it('gives the error of the loader as the cause', async () => {
      const { duckdb } = setup({
        tables: { ducks: startsWith(one(1), () => Promise.reject(offline)) },
      });
      await duckdb.database();
      expect((await caught(duckdb.refresh('ducks'))).cause).toBe(offline);
    });

    it('gives a SqlQueryError as the cause when DuckDB rejects the file', async () => {
      const { duckdb } = setup({
        tables: { ducks: startsWith(one(1), async () => broken()) },
      });
      await duckdb.database();
      const { cause, message } = await caught(duckdb.refresh('ducks'));
      expect(cause).toBeInstanceOf(SqlQueryError);
      expect((cause as SqlQueryError).kind).toBeTruthy();
      expect(message).toContain((cause as SqlQueryError).message);
    });

    it('says what the server answered to fromHttp()', async () => {
      const load = fromHttp('/api/ducks', { format: 'csv' });
      const { duckdb, rows } = setup({
        tables: { ducks: startsWith(one(1), load) },
      });
      const http = TestBed.inject(HttpTestingController);
      await duckdb.database();
      const refreshed = caught(duckdb.refresh('ducks'));
      const request = await vi.waitFor(() => http.expectOne('/api/ducks'));
      request.flush(new ArrayBuffer(0), {
        status: 503,
        statusText: 'Unavailable',
      });

      const error = await refreshed;
      expect(error).toMatchObject({
        code: 'refresh-failed',
        message: expect.stringMatching(/"ducks" did not refresh: .*503/),
      });
      expect(error.cause).toBeInstanceOf(HttpErrorResponse);
      await expect(rows()).resolves.toEqual([{ a: 1 }]);
    });

    it('keeps the rows when the file at a URL is broken, or gone', async () => {
      const url = 'https://example.com/broken-later.csv';
      serve(url, 'a\n1\n');
      const { duckdb, rows } = setup({ tables: { ducks: url } });
      await expect(rows()).resolves.toEqual([{ a: 1 }]);

      serve(url, broken().data);
      await expect(duckdb.refresh('ducks')).rejects.toMatchObject({
        code: 'refresh-failed',
      });
      const kept = served.get(url);
      served.delete(url);
      await expect(duckdb.refresh('ducks')).rejects.toMatchObject({
        code: 'refresh-failed',
        message:
          '[ngx-duckkit] The table "ducks" did not refresh: the server answered with status 404.',
      });
      if (kept) served.set(url, kept);
      await expect(rows()).resolves.toEqual([{ a: 1 }]);

      serve(url, 'a\n2\n');
      await duckdb.refresh('ducks');
      await expect(rows()).resolves.toEqual([{ a: 2 }]);
    });

    it.each([
      ['as text/html', 'text/html', '<!-- 1.2 -->\n<!doctype html>\n'],
      ['without a type', undefined, '<!doctype html>\n<html></html>\n'],
    ])(
      'keeps the rows when the server sends a web page %s for the URL, and names both',
      async (_, type, page) => {
        const url = 'https://example.com/page-later.csv?key=secret';
        serve(url, 'a\n1\n');
        const { duckdb, rows } = setup({ tables: { ducks: url } });
        await expect(rows()).resolves.toEqual([{ a: 1 }]);

        const headers = { ...(type && { 'content-type': type }) };
        fetched.mockImplementationOnce(
          async () => new Response(encode(page), { headers }),
        );
        await expect(duckdb.refresh('ducks')).rejects.toMatchObject({
          code: 'refresh-failed',
          message:
            '[ngx-duckkit] The table "ducks" did not refresh: for "https://example.com/page-later.csv", the server answered with a web page (HTML). Many do so for a URL that they do not know, or to have people log in.',
        });
        await expect(rows()).resolves.toEqual([{ a: 1 }]);
        expect(duckdb.tableVersion('ducks')).toBe(0);

        // As PHP sends a CSV file.
        fetched.mockImplementationOnce(
          async () => new Response('a\n2\n', { headers }),
        );
        await duckdb.refresh('ducks');
        await expect(rows()).resolves.toEqual([{ a: 2 }]);
      },
    );

    it('does not hide the error when the file cannot be dropped either', async () => {
      const engine = newEngine();
      const { duckdb } = setup(
        { tables: { ducks: startsWith(one(1), async () => broken()) } },
        [engine],
      );
      await duckdb.database();
      const drop = vi.fn(() => Promise.reject(new Error('still open')));
      engine.db.dropFile = drop;

      const error = await caught(duckdb.refresh('ducks'));
      expect(error.cause).toBeInstanceOf(SqlQueryError);
      expect(drop).toHaveBeenCalledTimes(1);
    });

    it('rejects when DuckDB does not take the file, and keeps the rows', async () => {
      const engine = newEngine();
      const { duckdb, rows } = setup(
        { tables: { ducks: startsWith(one(1), async () => one(2)) } },
        [engine],
      );
      await duckdb.database();
      const full = new Error('no memory left');
      vi.spyOn(engine.db, 'registerFileBuffer').mockRejectedValueOnce(full);

      await expect(duckdb.refresh('ducks')).rejects.toMatchObject({
        code: 'refresh-failed',
        cause: full,
      });
      await expect(rows()).resolves.toEqual([{ a: 1 }]);
      await duckdb.refresh('ducks');
      await expect(rows()).resolves.toEqual([{ a: 2 }]);
    });
  });

  describe('next to queries', () => {
    it('lets them run on the old rows while a loader downloads', async () => {
      const { load, started } = manual(one(1));
      const { duckdb, rows } = setup({ tables: { ducks: load } });
      await duckdb.database();
      const refreshed = duckdb.refresh('ducks');
      const [download] = await started(1);

      await expect(rows()).resolves.toEqual([{ a: 1 }]);
      await expect(rows()).resolves.toEqual([{ a: 1 }]);
      expect(duckdb.status()).toBe('ready');

      download.resolve(one(2));
      await refreshed;
      await expect(rows()).resolves.toEqual([{ a: 2 }]);
    });

    it('gives old rows to those queued before the replacement, and new ones to those after', async () => {
      const { load, started } = manual(one(1));
      const { duckdb, rows, calls, hold } = setup({ tables: { ducks: load } });
      await duckdb.database();
      const refreshed = duckdb.refresh('ducks');
      const [download] = await started(1);
      const select = hold(/^SELECT/);
      const create = hold(CREATE);

      const running = rows();
      await select.sent;
      const waiting = rows();
      await settle();
      download.resolve(one(2));
      await settle();
      const after = rows();
      select.release();
      await create.sent;
      const during = rows();
      await settle();
      const sent = calls.queries.length;

      await expect(running).resolves.toEqual([{ a: 1 }]);
      await expect(waiting).resolves.toEqual([{ a: 1 }]);
      // Nothing runs while DuckDB creates the table.
      expect(calls.queries).toHaveLength(sent);
      expect(calls.files.size).toBe(1);

      create.release();
      await refreshed;
      await expect(after).resolves.toEqual([{ a: 2 }]);
      await expect(during).resolves.toEqual([{ a: 2 }]);
      expect(calls.files.size).toBe(0);
    });

    it('lets those that wait go on after a refresh that failed', async () => {
      const { duckdb, rows, hold } = setup({
        tables: { ducks: startsWith(one(1), async () => broken()) },
      });
      await rows();
      const read = hold(/FROM read_csv/);
      const refreshed = caught(duckdb.refresh('ducks'));
      await read.sent;
      const waiting = rows();
      read.release();

      expect((await refreshed).code).toBe('refresh-failed');
      await expect(waiting).resolves.toEqual([{ a: 1 }]);
    });
  });

  describe('called again before it is done', () => {
    async function overlap() {
      const { load, started } = manual(one(0));
      const context = setup({ tables: { ducks: load } });
      await context.duckdb.database();
      const older = context.duckdb.refresh('ducks');
      const newer = context.duckdb.refresh('ducks');
      const [first, second] = await started(2);
      return { ...context, older, newer, first, second, started };
    }

    it('keeps the rows of the last call when the downloads end in order', async () => {
      const { duckdb, rows, older, newer, first, second } = await overlap();
      first.resolve(one(1));
      await older;
      await expect(rows()).resolves.toEqual([{ a: 1 }]);
      second.resolve(one(2));
      await newer;
      await expect(rows()).resolves.toEqual([{ a: 2 }]);
      expect(duckdb.tableVersion('ducks')).toBe(2);
    });

    it('keeps the rows of the last call when its download ends first', async () => {
      const { duckdb, rows, calls, older, newer, first, second } =
        await overlap();
      second.resolve(one(2));
      await newer;
      first.resolve(one(1));
      await expect(older).resolves.toBeUndefined();

      await expect(rows()).resolves.toEqual([{ a: 2 }]);
      // Not replaced a second time, so nothing needs to read it again.
      expect(duckdb.tableVersion('ducks')).toBe(1);
      expect(calls.files.size).toBe(0);
    });

    it('keeps the rows of the last call when the older one is done while DuckDB creates the table', async () => {
      const { rows, hold, older, newer, first, second } = await overlap();
      const create = hold(CREATE);
      second.resolve(one(2));
      await create.sent;
      first.resolve(one(1));
      await settle();
      create.release();
      await Promise.all([older, newer]);
      await expect(rows()).resolves.toEqual([{ a: 2 }]);
    });

    it.each([
      ['its download fails', () => Promise.reject(new Error('offline'))],
      ['its file is broken', async () => broken()],
    ])(
      'still takes the rows of the older call when the newer one fails first, as %s',
      async (_, result) => {
        const { duckdb, rows, older, newer, first, second } = await overlap();
        result().then(second.resolve, second.reject);
        await expect(newer).rejects.toMatchObject({ code: 'refresh-failed' });
        await expect(rows()).resolves.toEqual([{ a: 0 }]);

        first.resolve(one(1));
        await older;
        await expect(rows()).resolves.toEqual([{ a: 1 }]);
        expect(duckdb.tableVersion('ducks')).toBe(1);
      },
    );

    it('keeps the rows of the older call when the newer one fails after it', async () => {
      const { rows, older, newer, first, second } = await overlap();
      first.resolve(one(1));
      await older;
      second.reject(new Error('offline'));
      await expect(newer).rejects.toMatchObject({ code: 'refresh-failed' });
      await expect(rows()).resolves.toEqual([{ a: 1 }]);
    });

    it('keeps the rows of the newer call when the older one fails after it', async () => {
      const { rows, older, newer, first, second } = await overlap();
      second.resolve(one(2));
      await newer;
      first.reject(new Error('offline'));
      await expect(older).rejects.toMatchObject({ code: 'refresh-failed' });
      await expect(rows()).resolves.toEqual([{ a: 2 }]);
    });

    it('refreshes once more after an older call was left out', async () => {
      const { duckdb, rows, older, newer, first, second, started } =
        await overlap();
      second.resolve(one(2));
      await newer;
      first.resolve(one(1));
      await older;

      await duckdb.database();
      const last = duckdb.refresh('ducks');
      (await started(3))[2].resolve(one(3));
      await last;
      await expect(rows()).resolves.toEqual([{ a: 3 }]);
    });

    it('refreshes different tables independently, in whichever order they arrive', async () => {
      const ducks = manual(one(1));
      const ponds = manual(one(10));
      const { duckdb, rows } = setup({
        tables: { ducks: ducks.load, ponds: ponds.load },
      });
      await duckdb.database();
      const first = duckdb.refresh('ducks');
      const second = duckdb.refresh('ponds');
      const [duckFile] = await ducks.started(1);
      const [pondFile] = await ponds.started(1);

      pondFile.resolve(one(20));
      await second;
      await expect(rows('ponds')).resolves.toEqual([{ a: 20 }]);
      await expect(rows('ducks')).resolves.toEqual([{ a: 1 }]);

      duckFile.resolve(one(2));
      await first;
      await expect(rows('ducks')).resolves.toEqual([{ a: 2 }]);
      expect(duckdb.tableVersion('ducks')).toBe(1);
      expect(duckdb.tableVersion('ponds')).toBe(1);
    });

    it('refreshes one table while the other fails', async () => {
      const { duckdb, rows } = setup({
        tables: {
          ducks: startsWith(one(1), async () => one(2)),
          ponds: startsWith(one(10), async () => broken()),
        },
      });
      await duckdb.database();
      const [ducks, ponds] = await Promise.allSettled([
        duckdb.refresh('ducks'),
        duckdb.refresh('ponds'),
      ]);
      expect(ducks.status).toBe('fulfilled');
      expect(ponds).toMatchObject({
        status: 'rejected',
        reason: { code: 'refresh-failed' },
      });
      await expect(rows('ducks')).resolves.toEqual([{ a: 2 }]);
      await expect(rows('ponds')).resolves.toEqual([{ a: 10 }]);
    });
  });

  it('runs the loader in an injection context, with a signal that has not aborted, and says that it is a refresh', async () => {
    const VALUE = new InjectionToken('VALUE', { factory: () => 2 });
    const aborted: boolean[] = [];
    const load = startsWith(one(1), async ({ signal }) => {
      aborted.push(signal.aborted);
      return one(inject(VALUE));
    });
    const { duckdb, rows } = setup({ tables: { ducks: load } });
    await duckdb.database();
    await duckdb.refresh('ducks');
    await expect(rows()).resolves.toEqual([{ a: 2 }]);
    expect(aborted).toEqual([false]);
    expect(load.mock.calls.map(([{ refresh }]) => refresh)).toEqual([
      false,
      true,
    ]);
  });

  describe('when its injector is destroyed', () => {
    it('rejects while the file downloads, and aborts the signal', async () => {
      const { load, started } = manual(one(1));
      const { duckdb, child, calls } = setup({ tables: { ducks: load } });
      await duckdb.database();
      const refreshed = caught(duckdb.refresh('ducks'));
      const [download] = await started(1);
      expect(download.signal.aborted).toBe(false);
      const sent = calls.queries.length;

      child.destroy();

      expect((await refreshed).code).toBe('destroyed');
      expect(download.signal.aborted).toBe(true);
      // One that comes all the same is not used.
      download.resolve(one(2));
      await settle();
      expect(calls.queries).toHaveLength(sent);
      expect(calls.files.size).toBe(0);
    });

    it('cancels the download of a URL', async () => {
      const url = 'https://example.com/cancelled.csv';
      serve(url, 'a\n1\n');
      const { duckdb, child, rows } = setup({ tables: { ducks: url } });
      await rows();
      fetched.mockClear();
      fetched.mockImplementationOnce(() => new Promise(() => undefined));
      const refreshed = caught(duckdb.refresh('ducks'));
      const signal = await vi.waitFor(() => {
        const sent = fetched.mock.lastCall?.[1]?.signal;
        if (!sent) throw new Error('Not sent yet.');
        return sent;
      });
      expect(signal.aborted).toBe(false);

      child.destroy();

      expect((await refreshed).code).toBe('destroyed');
      expect(signal.aborted).toBe(true);
    });

    it('cancels the request of fromHttp()', async () => {
      const load = fromHttp('/api/ducks', { format: 'csv' });
      const { duckdb, child } = setup({
        tables: { ducks: startsWith(one(1), load) },
      });
      const http = TestBed.inject(HttpTestingController);
      await duckdb.database();
      const refreshed = caught(duckdb.refresh('ducks'));
      const request = await vi.waitFor(() => http.expectOne('/api/ducks'));

      child.destroy();

      expect((await refreshed).code).toBe('destroyed');
      expect(request.cancelled).toBe(true);
    });

    it('rejects while DuckDB creates the table, aborts the signal, and drops the file', async () => {
      const { load, started } = manual(one(1));
      const { duckdb, child, calls, hold } = setup({ tables: { ducks: load } });
      await duckdb.database();
      const refreshed = caught(duckdb.refresh('ducks'));
      const [download] = await started(1);
      const create = hold(CREATE);
      download.resolve(one(2));
      await create.sent;
      expect(calls.files.size).toBe(1);

      child.destroy();

      expect((await refreshed).code).toBe('destroyed');
      expect(download.signal.aborted).toBe(true);
      create.release();
      await vi.waitFor(() => expect(calls.files.size).toBe(0));
    });

    it('creates no table when DuckDB was still taking the file', async () => {
      const engine = newEngine();
      const { duckdb, child, calls } = setup(
        { tables: { ducks: startsWith(one(1), async () => one(2)) } },
        [engine],
      );
      const register = engine.db.registerFileBuffer.bind(engine.db);
      const taken = defer<void>();
      engine.db.registerFileBuffer = async (name, data) => {
        await register(name, data);
        await taken.promise;
      };
      const refreshed = caught(duckdb.refresh('ducks'));
      await vi.waitFor(() => expect(calls.files.size).toBe(1));
      const sent = calls.queries.length;

      child.destroy();
      expect((await refreshed).code).toBe('destroyed');
      taken.resolve();

      await vi.waitFor(() => expect(calls.files.size).toBe(0));
      expect(calls.queries).toHaveLength(sent);
    });

    it('rejects a call after that, without a download', async () => {
      const load = vi.fn(async () => one(1));
      const { duckdb, child, instantiate } = setup({ tables: { ducks: load } });
      child.destroy();
      await expect(duckdb.refresh('ducks')).rejects.toMatchObject({
        code: 'destroyed',
      });
      expect(load).not.toHaveBeenCalled();
      expect(instantiate).not.toHaveBeenCalled();
    });
  });

  describe('when the worker fails', () => {
    it('rejects while the file downloads, and the next refresh starts DuckDB again', async () => {
      const { engines, failed, fail } = failingWorker();
      const { load, started } = manual(one(1));
      const { duckdb, rows, instantiate } = setup({ tables: { ducks: load } }, [
        ...engines,
      ]);
      await duckdb.database();
      const refreshed = caught(duckdb.refresh('ducks'));
      const [download] = await started(1);

      fail();

      expect(await refreshed).toBe(failed);
      expect(download.signal.aborted).toBe(true);
      expect(duckdb.status()).toBe('error');
      expect(duckdb.error()).toBe(failed);
      expect(duckdb.tableVersion('ducks')).toBe(0);

      load.mockImplementation(async () => one(3));
      await duckdb.refresh('ducks');
      expect(instantiate).toHaveBeenCalledTimes(2);
      expect(duckdb.status()).toBe('ready');
      expect(duckdb.error()).toBeUndefined();
      await expect(rows()).resolves.toEqual([{ a: 3 }]);

      // The download for the worker that failed changes nothing any more.
      download.resolve(one(2));
      await settle();
      await expect(rows()).resolves.toEqual([{ a: 3 }]);
      expect(duckdb.tableVersion('ducks')).toBe(1);
    });

    it('rejects while DuckDB creates the table, and the next refresh works', async () => {
      const { engines, failed, fail } = failingWorker();
      const load = startsWith(one(1), async () => one(2));
      const { duckdb, rows, hold } = setup(
        { tables: { ducks: load } },
        engines,
      );
      await expect(rows()).resolves.toEqual([{ a: 1 }]);
      // Never released, as a worker that failed never answers.
      const create = hold(CREATE);
      const refreshed = caught(duckdb.refresh('ducks'));
      await create.sent;

      fail();

      expect(await refreshed).toBe(failed);
      // DuckDB may have done it before it failed, so what shows the table looks again.
      expect(duckdb.tableVersion('ducks')).toBe(1);
      await duckdb.refresh('ducks');
      await expect(rows()).resolves.toEqual([{ a: 2 }]);
      expect(duckdb.tableVersion('ducks')).toBe(2);
      expect(engines[1].calls.files.size).toBe(0);
    });
  });

  describe('tableVersion()', () => {
    it('goes up only once the table is replaced', async () => {
      const { load, started } = manual(one(1));
      const { duckdb, rows, hold } = setup({ tables: { ducks: load } });
      await rows();
      expect(duckdb.tableVersion('ducks')).toBe(0);

      const refreshed = duckdb.refresh('ducks');
      const [download] = await started(1);
      expect(duckdb.tableVersion('ducks')).toBe(0);
      const create = hold(CREATE);
      download.resolve(one(2));
      await create.sent;
      expect(duckdb.tableVersion('ducks')).toBe(0);
      create.release();
      await refreshed;
      expect(duckdb.tableVersion('ducks')).toBe(1);
    });

    it('is the same for a name in any case, and apart for each table', async () => {
      const { duckdb } = setup({
        tables: { Ducks: async () => one(1), ponds: async () => one(1) },
      });
      await duckdb.refresh('Ducks');
      await duckdb.refresh('Ducks');
      for (const name of ['Ducks', 'ducks', 'DUCKS'])
        expect(duckdb.tableVersion(name)).toBe(2);
      expect(duckdb.tableVersion('ponds')).toBe(0);
      expect(duckdb.tableVersion('toString')).toBe(0);
      expect(duckdb.tableVersion('__proto__')).toBe(0);
    });

    it('goes up for all tables, and schemaVersion() for any change', async () => {
      const { duckdb } = setup({ tables: { ducks: async () => one(1) } });
      const versions = () => [
        duckdb.tableVersion('ducks'),
        duckdb.tableVersion('ponds'),
        duckdb.schemaVersion(),
      ];
      expect(versions()).toEqual([0, 0, 0]);
      await duckdb.refresh('ducks');
      expect(versions()).toEqual([1, 0, 1]);

      const end = duckdb.beginChange();
      expect(versions()).toEqual([1, 0, 1]);
      end(true);
      end(true);
      expect(versions()).toEqual([2, 1, 2]);
      duckdb.beginChange()(false);
      duckdb.beginChange([])(true);
      expect(versions()).toEqual([2, 1, 2]);
    });

    it('is a signal read, whose new value comes with the new rows', async () => {
      const { duckdb, rows } = setup({
        tables: { ducks: startsWith(one(1), async () => one(2)) },
      });
      const version = computed(() => duckdb.tableVersion('DUCKS'));
      // Read before DuckDB has started.
      expect(version()).toBe(0);
      expect(duckdb.status()).toBe('idle');

      await duckdb.database();
      await duckdb.refresh('ducks');

      expect(version()).toBe(1);
      await expect(rows()).resolves.toEqual([{ a: 2 }]);
    });
  });
});
