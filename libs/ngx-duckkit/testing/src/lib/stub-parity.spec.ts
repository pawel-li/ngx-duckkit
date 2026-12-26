import { EnvironmentProviders } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  DuckDB,
  DuckDBOptions,
  DuckkitError,
  provideDuckDB,
  sql,
  SqlQuery,
  SqlQueryError,
  SqlRow,
  SqlRowParser,
  SqlRowValidationError,
  toSqlQuery,
} from 'ngx-duckkit';
import { WORKER_FAILURES } from '../../../src/lib/database/instantiate/constants';
import { textOf } from '../../../src/testing/files';
import { nodeDuckDB } from '../../../src/testing/node-duckdb';
import {
  callableStandardSchema,
  plainStandardSchema,
} from '../../../src/testing/schemas';
import { takeEngine } from './engine';
import { provideDuckDBStub } from './provide-duckdb-stub';
import { provideDuckDBTesting } from './provide-duckdb-testing';
import { DuckDBTestingController } from './testing-controller';

/*
 * The stub copies a few small rules of DuckDB. Here the same steps run on a real one and on the
 * stub, and both have to give the same.
 */

// The real one takes seconds to start on a busy machine.
vi.setConfig({ testTimeout: 30_000 });

interface Steps {
  readonly duckdb: DuckDB;
  /** What only the test of the stub does, in place of DuckDB. */
  answer(answer: (stub: DuckDBTestingController) => void): void;
  /** Notes what both have to give. */
  see(...values: unknown[]): void;
}

/** The `DuckDB` of a new test. */
function setup(provider: EnvironmentProviders): DuckDB {
  TestBed.resetTestingModule().configureTestingModule({
    providers: [provider],
  });
  return TestBed.inject(DuckDB);
}

async function both(
  options: DuckDBOptions,
  steps: (steps: Steps) => Promise<void>,
): Promise<void> {
  const run = async (stub: boolean) => {
    const seen: unknown[] = [];
    await steps({
      duckdb: setup(stub ? provideDuckDBStub() : provideDuckDBTesting(options)),
      answer: (answer) =>
        stub && answer(TestBed.inject(DuckDBTestingController)),
      see: (...values) => seen.push(...values),
    });
    return seen;
  };
  const real = await run(false);
  expect(real.length).toBeGreaterThan(0);
  expect(await run(true)).toEqual(real);
}

/** A DuckDB whose worker stays busy with `SELECT 1`. */
async function busyDuckDB() {
  const { db } = nodeDuckDB(await takeEngine());
  const connect = db.connect.bind(db);
  const busy = vi.fn(() => new Promise<never>(() => undefined));
  db.connect = async () => {
    const connection = await connect();
    const { query } = connection;
    connection.query = (text: string) =>
      text === 'SELECT 1' ? busy() : query(text);
    return connection;
  };
  return { db, busy };
}

/** What a promise rejects with. */
function caught(promise: Promise<unknown>): Promise<DuckkitError> {
  return promise.then(
    () => Promise.reject(new Error('It did not reject.')),
    (error: DuckkitError) => error,
  );
}

/** All that an app can read of an error. `toEqual()` compares only the message and the cause. */
function fieldsOf(error: DuckkitError) {
  const { name, message, code } = error;
  const { cause } = error as { cause?: { message?: string } };
  const { query, kind, subtype, position, identifier, candidates } =
    error as SqlQueryError;
  return {
    ...{ name, message, code, isError: error instanceof Error },
    ...{ query, kind, subtype, position, identifier, candidates },
    // What DuckDB reports has more fields than an app sees.
    cause: query ? undefined : cause?.message,
  };
}

const orders: DuckDBOptions = {
  init: ({ connection }) =>
    connection.query(`CREATE TABLE orders AS SELECT 1 AS id, 'EMEA' AS region`),
};

const csv = async () => ({
  data: new TextEncoder().encode('id\n1'),
  format: 'csv' as const,
});

describe('the stub and a real DuckDB', () => {
  it('give rows, and the same status before and after', () =>
    both(orders, async ({ duckdb, answer, see }) => {
      const state = () => [duckdb.status(), duckdb.error(), duckdb.download()];
      see(state());
      const rows = duckdb.query(toSqlQuery('FROM orders'));
      see(state());
      answer((stub) =>
        stub.expectOne('orders').flush([{ id: 1, region: 'EMEA' }]),
      );
      see(await rows, state());
    }));

  it.each<[string, (duckdb: DuckDB, query: SqlQuery) => Promise<unknown>]>([
    ['query()', (duckdb, query) => duckdb.query(query)],
    ['exec()', (duckdb, query) => duckdb.exec(query)],
    ['toFile()', (duckdb, query) => duckdb.toFile(query, 'orders.csv')],
  ])('reject %s with the same SqlQueryError', async (_, run) => {
    // Letters of two and four bytes, and a line, before the place.
    const text = `SELECT 'zażółć 🦆' AS label,\n  regio FROM orders`;
    const query = toSqlQuery(text);
    const real = await caught(run(setup(provideDuckDBTesting(orders)), query));
    expect(real).toBeInstanceOf(SqlQueryError);
    const { message, kind, subtype, position, identifier, candidates } =
      real as SqlQueryError;
    expect(position).toBe(text.indexOf('regio'));
    expect(candidates).toEqual(['region']);

    const failed = caught(run(setup(provideDuckDBStub()), query));
    TestBed.inject(DuckDBTestingController)
      .expectOne('regio')
      .error({
        ...{ kind: kind ?? '', subtype, position, identifier, candidates },
        // As DuckDB reports it, which is without the kind and the line of SQL.
        message: message
          .replace(`${kind} Error: `, '')
          .replace(/\n\nLINE \d+: .*$/s, ''),
      });
    const error = await failed;
    expect(error).toBeInstanceOf(SqlQueryError);
    expect(fieldsOf(error)).toEqual(fieldsOf(real));
  });

  it('reject a parameterized sql query with the same SqlQueryError and position', async () => {
    const query = sql`SELECT 'zażółć 🦆' AS label, ${12345} AS n, ${'EMEA'} AS r,
  regio FROM orders`;
    const real = await caught(setup(provideDuckDBTesting(orders)).query(query));
    expect(real).toBeInstanceOf(SqlQueryError);
    const { message, kind, subtype, position, identifier, candidates } =
      real as SqlQueryError;
    expect(position).toBe(query.text.indexOf('regio'));

    const failed = caught(setup(provideDuckDBStub()).query(query));
    TestBed.inject(DuckDBTestingController)
      .expectOne('regio')
      .error({
        ...{ kind: kind ?? '', subtype, position, identifier, candidates },
        message: message
          .replace(`${kind} Error: `, '')
          .replace(/\n\nLINE \d+: .*$/s, ''),
      });
    const error = await failed;
    expect(error).toBeInstanceOf(SqlQueryError);
    expect(fieldsOf(error)).toEqual(fieldsOf(real));
  });

  it('check rows with the same parsers, and say which row is wrong', () =>
    both(orders, async ({ duckdb, answer, see }) => {
      const label = (row: unknown) => ({ value: (row as SqlRow)['region'] });
      const parsers: Record<string, SqlRowParser<unknown>> = {
        function: (row) => row['id'],
        parse: {
          parse(row: SqlRow) {
            return this === parsers['parse'] && row['region'];
          },
        },
        plain: plainStandardSchema(label),
        // Both a function and a Standard Schema: the schema comes first.
        callable: callableStandardSchema((row) => ({ value: [label(row)] })),
        async: plainStandardSchema(async (row) => label(row)),
        wrong: plainStandardSchema(() => ({
          issues: [{ message: 'no', path: ['id'] }],
        })),
      };
      for (const [name, parser] of Object.entries(parsers)) {
        const query = duckdb.query(toSqlQuery('FROM orders'), parser, {
          debugName: 'orders',
          changes: ['orders'],
        });
        const done = query.catch((error: SqlRowValidationError) => [
          fieldsOf(error),
          error.index,
          error.issues,
          error instanceof SqlRowValidationError,
        ]);
        answer((stub) =>
          stub.expectOne('orders').flush([{ id: 1, region: 'EMEA' }]),
        );
        see(name, await done, duckdb.tableVersion('orders'));
      }
    }));

  it.each<[string, string, SqlRowParser<unknown>]>([
    ['passes', 'on', (row) => ({ ...row })],
    ['refuses', 'a changed', (row) => ({ ...row, id: 0 })],
    [
      'refuses',
      'a wrong',
      plainStandardSchema(() => ({ issues: [{ message: 'no' }] })),
    ],
  ])("%s %s first row with validate: 'first'", (_, __, parser) =>
    both(orders, async ({ duckdb, answer, see }) => {
      const parse = vi.fn(typeof parser === 'function' ? parser : undefined);
      const query = duckdb.query(
        toSqlQuery('FROM orders, range(2)'),
        typeof parser === 'function' ? parse : parser,
        { validate: 'first' },
      );
      const done = query.catch(fieldsOf);
      const row = { id: 1, region: 'EMEA' };
      answer((stub) =>
        stub.expectOne('orders').flush([
          { ...row, range: 0 },
          { ...row, range: 1 },
        ]),
      );
      see(await done, parse.mock.calls.length);
    }),
  );

  it('give nothing for exec(), and say that a table changed', () =>
    both(orders, async ({ duckdb, answer, see }) => {
      const write = duckdb.exec(
        toSqlQuery(`INSERT INTO orders VALUES (2, 'APAC') RETURNING id`),
        { changes: ['orders'] },
      );
      answer((stub) => stub.expectOne('INSERT').flush([{ id: 2 }]));
      see(await write, duckdb.tableVersion('orders'));
    }));

  it('say after the same writes that a table changed', () =>
    both(orders, async ({ duckdb, answer, see }) => {
      const run = async (text: string, fails = false) => {
        const query = duckdb.query(toSqlQuery(text), { changes: ['ORDERS'] });
        const done = query.then(
          () => 'done',
          () => 'failed',
        );
        answer((stub) => {
          const request = stub.expectOne(/./);
          if (fails) request.error('Binder Error: no');
          else request.flush([]);
        });
        see(await done, duckdb.tableVersion('orders'));
      };
      see(duckdb.tableVersion('orders'));
      await run(`INSERT INTO orders VALUES (2, 'APAC')`);
      await run('DELETE FROM orders WHERE nope', true);
      await run('DELETE FROM orders; DELETE FROM orders WHERE nope', true);
      await run('DELETE FROM orders;');
      see(duckdb.tableVersion('Orders'), duckdb.tableVersion('others'));
      // DuckDB folds only A to Z.
      see(duckdb.tableVersion('ŻURAW'));
      const write = duckdb.query(toSqlQuery('SELECT 1'), {
        changes: ['żuraw', 'x', 'X'],
      });
      answer((stub) => stub.expectOne(/./).flush([]));
      await write;
      see(...['ŻURAW', 'żURAW', 'x'].map((name) => duckdb.tableVersion(name)));
    }));

  it('count the changes of tables, named or not', () =>
    both(orders, async ({ duckdb, answer, see }) => {
      const count = () =>
        see(
          duckdb.tableVersion('orders'),
          duckdb.tableVersion('others'),
          duckdb.schemaVersion(),
          duckdb.sessions(),
        );
      count();
      const write = duckdb.exec(
        toSqlQuery(`INSERT INTO orders VALUES (2, 'APAC')`),
        { changes: ['orders'] },
      );
      answer((stub) => stub.expectOne('INSERT').flush());
      await write;
      count();
      const end = duckdb.beginChange();
      count();
      end(true);
      end(true);
      count();
      duckdb.beginChange()(false);
      duckdb.beginChange([])(true);
      duckdb.beginChange(['others'])(true);
      count();
    }));

  it('refresh a table, or say why not', () => {
    // For the first refresh, which starts DuckDB, and for the second.
    const load = vi
      .fn(csv)
      .mockImplementationOnce(csv)
      .mockRejectedValueOnce(new Error('offline'));
    return both({ tables: { orders: load } }, async (steps) => {
      const { duckdb, answer, see } = steps;
      const refresh = duckdb.refresh('orders');
      see(duckdb.status());
      answer((stub) => stub.expectRefresh('orders').flush());
      see(await refresh, duckdb.status(), duckdb.tableVersion('orders'));

      const failing = caught(duckdb.refresh('orders'));
      answer((stub) => stub.expectRefresh('orders').error('offline'));
      see(fieldsOf(await failing));
      see(duckdb.status(), duckdb.error(), duckdb.tableVersion('orders'));
    });
  });

  it('give a file with the name and what is in it', () =>
    both(orders, async ({ duckdb, answer, see }) => {
      const query = toSqlQuery('FROM orders');
      const saved = duckdb.toFile(query, 'My orders.csv');
      answer((stub) => stub.expectOne('orders').flush('id,region\n1,EMEA\n'));
      const file = await saved;
      see(file instanceof File, file.name, await textOf(file));
      see(duckdb.status());
    }));

  it('fail to start with one error for all, and then start again', async () => {
    let starts = 0;
    const init = () => {
      if (++starts === 1) throw new Error('No data');
    };
    await both({ init }, async ({ duckdb, answer, see }) => {
      const first = caught(duckdb.query(toSqlQuery('SELECT 1 AS a')));
      const second = caught(duckdb.query(toSqlQuery('SELECT 2 AS a')));
      const table = duckdb.tableVersion('orders');
      answer((stub) => stub.failStart('No data'));
      const error = await first;
      see(fieldsOf(error), (await second) === error, duckdb.error() === error);
      see(duckdb.status(), duckdb.tableVersion('orders') - table);

      const again = duckdb.query(toSqlQuery('SELECT 1 AS a'));
      see(duckdb.status(), duckdb.error());
      answer((stub) => stub.expectOne('SELECT 1').flush([{ a: 1 }]));
      see(await again, duckdb.status());
    });
  });

  it('follow the signal of a query, and end with their injector', () =>
    both({ tables: { orders: csv } }, async ({ duckdb, see }) => {
      const query = toSqlQuery('SELECT 1');
      const reason = new Error('Not needed any more');
      const aborted = { signal: AbortSignal.abort(reason) };
      see((await caught(duckdb.query(query, aborted))) === reason);
      see(duckdb.status());

      const controller = new AbortController();
      const waiting = caught(duckdb.query(query, controller));
      controller.abort(reason);
      see((await waiting) === reason, duckdb.status());

      TestBed.resetTestingModule();
      see(fieldsOf(await caught(duckdb.query(query))));
      see(fieldsOf(await caught(duckdb.refresh('orders'))));
    }));

  it('lose the worker with one error for all, and then start again', async () => {
    const worker = new AbortController();
    const steps = async (duckdb: DuckDB, fail: () => Promise<void> | void) => {
      const write = caught(
        duckdb.query(toSqlQuery('SELECT 1'), { changes: ['orders'] }),
      );
      const read = caught(duckdb.query(toSqlQuery('SELECT 2')));
      await fail();
      const status = duckdb.status();
      const error = duckdb.error() as DuckkitError;
      const same = [(await write) === error, (await read) === error];
      duckdb.query(toSqlQuery('SELECT 3')).catch(() => undefined);
      return {
        ...{ status, error: fieldsOf(error), same },
        version: duckdb.tableVersion('orders'),
        next: [duckdb.status(), duckdb.error()],
      };
    };

    const { db, busy } = await busyDuckDB();
    WORKER_FAILURES.set(db, worker);
    const failed = new DuckkitError(
      'worker-failed',
      '[ngx-duckkit] The DuckDB worker failed: out of memory',
      { cause: new Error('out of memory') },
    );
    const real = await steps(
      setup(provideDuckDB({ instantiate: async () => db })),
      async () => {
        await vi.waitFor(() => expect(busy).toHaveBeenCalled());
        worker.abort(failed);
      },
    );
    expect(real).toMatchObject({ status: 'error', same: [true, true] });

    const stub = await steps(setup(provideDuckDBStub()), () =>
      TestBed.inject(DuckDBTestingController).failWorker('out of memory'),
    );
    expect(stub).toEqual(real);
  });

  it('give the error of a timeout, and end with restart()', async () => {
    const steps = async (duckdb: DuckDB, timeOut: () => void) => {
      duckdb.restart();
      const seen: unknown[] = [duckdb.status()];
      const see = () => seen.push(duckdb.status(), duckdb.error()?.message);
      const query = toSqlQuery('SELECT 1');
      const slow = caught(
        duckdb.exec(query, { timeout: 200, changes: ['orders'] }),
      );
      timeOut();
      seen.push(fieldsOf(await slow));
      see();
      const waiting = caught(duckdb.query(toSqlQuery('SELECT 2')));
      duckdb.restart();
      see();
      const error = duckdb.error() as DuckkitError;
      seen.push((await waiting) === error, fieldsOf(error));
      duckdb.restart();
      seen.push(duckdb.error() === error);
      duckdb.query(toSqlQuery('SELECT 3')).catch(() => undefined);
      see();
      return seen;
    };
    const { db } = await busyDuckDB();
    const real = await steps(
      setup(provideDuckDB({ instantiate: async () => db })),
      () => undefined,
    );
    expect(real[1]).toMatchObject({ code: 'query-timeout' });

    const stub = await steps(setup(provideDuckDBStub()), () =>
      TestBed.inject(DuckDBTestingController)
        .expectOne('SELECT 1')
        .error(
          new DuckkitError(
            'query-timeout',
            '[ngx-duckkit] The query took longer than its timeout of 200 ms.',
          ),
        ),
    );
    expect(stub).toEqual(real);
  });

  it('reject with the abort reason when signal aborts during an async schema parser', async () => {
    await both({}, async ({ duckdb, answer, see }) => {
      let release!: () => void;
      const controller = new AbortController();
      const reason = new Error('schema-aborted');
      const schema = {
        '~standard': {
          version: 1 as const,
          vendor: 'test',
          validate: async (value: unknown) => {
            await new Promise<void>((resolve) => (release = resolve));
            return { value };
          },
        },
      };
      const running = caught(
        duckdb.query(sql`SELECT 1 AS a`, schema, {
          signal: controller.signal,
        }),
      );
      answer((stub) => stub.expectOne('SELECT 1 AS a').flush([{ a: 1 }]));
      await vi.waitUntil(() => release !== undefined, 10_000);
      controller.abort(reason);
      const error = await running;
      release();
      see(error === reason, (error as Error).message);
    });
  });
});
