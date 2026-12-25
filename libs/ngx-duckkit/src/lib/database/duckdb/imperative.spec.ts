import {
  ApplicationRef,
  DestroyRef,
  EnvironmentInjector,
  createEnvironmentInjector,
  inject,
  runInInjectionContext,
} from '@angular/core';
import { TestBed } from '@angular/core/testing';
import type { AsyncDuckDB } from '@duckdb/duckdb-wasm';
import {
  patchState,
  signalStore,
  withMethods,
  withProps,
  withState,
} from '@ngrx/signals';
import type { Table } from 'apache-arrow';
import { Subject, finalize, from, switchMap } from 'rxjs';
import { z } from 'zod';
import {
  NodeDuckDBCalls,
  duckdbDistFiles,
  nodeDuckDB,
  startBlockingDuckDB,
  startWorkerDuckDB,
} from '../../../testing/node-duckdb';
import {
  callableStandardSchema,
  plainStandardSchema,
} from '../../../testing/schemas';
import { SqlResultError } from '../../core/rows/errors';
import { tableToColumns, tableToRows } from '../../core/rows/rows';
import { SqlRow } from '../../core/rows/types';
import { SqlRowValidationError } from '../../core/schema/errors';
import { sql } from '../../core/sql/sql';
import { sqlResource } from '../../resource/sql-resource/sql-resource';
import { SqlQueryError } from '../errors/errors';
import { DuckDBInitContext } from '../instantiate/types';
import { DuckDB, provideDuckDB } from './duckdb';
import { DuckDBArrowTable } from './types';

// Some of the tests start DuckDB in a worker, which takes seconds on a busy machine.
vi.setConfig({ testTimeout: 30_000 });

/** It ships another build than the versions before. */
const IS_DUCKDB_2 = duckdbDistFiles().includes('duckdb-base.wasm');

const Duck = z.object({
  id: z.number().int(),
  name: z.string(),
  // A DATE arrives as a number.
  ringed_on: z.coerce.date(),
});
type Duck = z.infer<typeof Duck>;

const createDucks = ({ connection }: DuckDBInitContext) =>
  connection.query(`
    CREATE OR REPLACE TABLE ducks AS FROM (VALUES
      (1, 'Mallard', DATE '2024-05-01'), (2, 'Teal', DATE '2024-05-02')
    ) t(id, name, ringed_on)`);

const mallard: Duck = {
  id: 1,
  name: 'Mallard',
  ringed_on: new Date('2024-05-01'),
};

/** Fails where `inject()` works, so what comes after it has to do without. */
function expectNoInjectionContext(): void {
  expect(() => inject(DuckDB)).toThrow(/injection context/);
}

describe('DuckDB, called from code', () => {
  let blocking: Awaited<ReturnType<typeof startBlockingDuckDB>>;
  let duckdb: DuckDB;
  let calls: NodeDuckDBCalls;
  /** What a route with `provideDuckDB()` in its providers has. */
  let injector: EnvironmentInjector;
  let lifetime: DestroyRef;

  beforeAll(async () => {
    blocking = await startBlockingDuckDB();
  });

  function setup(db: AsyncDuckDB): void {
    injector = createEnvironmentInjector(
      [provideDuckDB({ instantiate: async () => db, init: createDucks })],
      TestBed.inject(EnvironmentInjector),
    );
    duckdb = injector.get(DuckDB);
    lifetime = injector.get(DestroyRef);
  }

  beforeEach(() => {
    const engine = nodeDuckDB(blocking);
    calls = engine.calls;
    setup(engine.db);
  });

  afterEach(() => {
    if (!lifetime.destroyed) injector.destroy();
  });

  const settle = () => TestBed.inject(ApplicationRef).whenStable();
  /** The names in the table, in a resource that follows it. */
  const followNames = () => {
    const names = sqlResource(
      ({ sql, table }) => sql`SELECT name FROM ${table('ducks')} ORDER BY id`,
      (row) => row['name'],
      { injector, defaultValue: [] },
    );
    return async () => {
      await settle();
      return names.value();
    };
  };
  const readNames = () =>
    duckdb.query(sql`SELECT name FROM ducks ORDER BY id`, (row) => row['name']);

  /** DuckDB in a worker, so that it runs a query while the test goes on. */
  async function setupWorker() {
    const db = await startWorkerDuckDB();
    /** Each statement that the worker got, once it runs. */
    const running: string[] = [];
    const connect = db.connect.bind(db);
    db.connect = async () => {
      const connection = await connect();
      const prepare = connection.prepare.bind(connection);
      connection.prepare = async (text: string) => {
        const statement = await prepare(text);
        const query = statement.query.bind(statement);
        statement.query = (...values: unknown[]) => {
          const result = query(...values);
          running.push(text);
          return result;
        };
        return statement as never;
      };
      return connection;
    };
    injector.destroy();
    setup(db);
    await duckdb.database();
    return { db, running };
  }
  const counting = (to: number) => expect.stringContaining(`range(${to} `);
  /** Counts to a number that takes DuckDB a while. */
  const slow = 60_000_000;

  describe('query() with a schema', () => {
    it('checks the rows and gives them the type of the schema', async () => {
      const ducks = await duckdb.query(
        sql`SELECT * FROM ducks WHERE id = ${1}`,
        Duck,
      );

      expectTypeOf(ducks).toEqualTypeOf<Duck[]>();
      expect(ducks).toEqual([mallard]);
    });

    it('takes every parser that sqlResource() takes', async () => {
      const first = sql`SELECT id, name FROM ducks WHERE id = 1`;
      const label = (value: unknown) => ({
        value: { label: `duck ${(value as SqlRow)['name']}` },
      });
      const shout = {
        mark: '!',
        parse(row: SqlRow) {
          return `${row['name']}${this.mark}`;
        },
      };
      const plain = await duckdb.query(first, plainStandardSchema(label));
      const callable = await duckdb.query(first, callableStandardSchema(label));
      const names = await duckdb.query(first, (row) => String(row['name']));
      const loud = await duckdb.query(first, shout);

      expectTypeOf(plain).toEqualTypeOf<{ label: string }[]>();
      // Calling it could also give its errors; the row type leaves them out.
      expectTypeOf(callable).toEqualTypeOf<{ label: string }[]>();
      expectTypeOf(names).toEqualTypeOf<string[]>();
      expectTypeOf(loud).toEqualTypeOf<string[]>();
      expect(plain).toEqual([{ label: 'duck Mallard' }]);
      expect(callable).toEqual(plain);
      expect(names).toEqual(['Mallard']);
      expect(loud).toEqual(['Mallard!']);
    });

    it('rejects with the first wrong row, and names the query', async () => {
      const error = await duckdb
        .query(
          sql`SELECT id, if(id > ${1}, NULL, name) AS name, ringed_on FROM ducks ORDER BY id`,
          Duck,
        )
        .catch((thrown: unknown) => thrown);

      expect(error).toBeInstanceOf(SqlRowValidationError);
      expect(error).toMatchObject({
        code: 'row-invalid',
        index: 1,
        issues: [{ path: ['name'] }],
        query: {
          text: 'SELECT id, if(id > ?, NULL, name) AS name, ringed_on FROM ducks ORDER BY id',
          params: [1],
        },
      });
      expect(z.prettifyError(error as z.ZodError)).toContain('at name');
    });

    it('passes on what a function throws, and rejects with the errors of DuckDB as without a schema', async () => {
      const refused = new Error('not a duck');
      const parse = vi.fn(() => {
        throw refused;
      });

      await expect(duckdb.query(sql`FROM ducks`, parse)).rejects.toBe(refused);
      expect(parse).toHaveBeenCalledTimes(1);

      await expect(
        duckdb.query(sql`SELECT nam FROM ducks`, parse),
      ).rejects.toMatchObject({ code: 'query-failed', candidates: ['name'] });
      await expect(
        duckdb.query(sql`SELECT 1 AS id, 2 AS id`, parse),
      ).rejects.toBeInstanceOf(SqlResultError);
      expect(parse).toHaveBeenCalledTimes(1);
    });

    it('takes the options third, and second without a schema', async () => {
      const { signal } = new AbortController();
      const names = followNames();
      expect(await names()).toEqual(['Mallard', 'Teal']);

      const gone = await duckdb.query(
        sql`DELETE FROM ducks WHERE id = ${1} RETURNING *`,
        Duck,
        { signal, changes: ['ducks'] },
      );
      expect(gone).toEqual([mallard]);
      expect(await names()).toEqual(['Teal']);

      const left = await duckdb.query<{ id: number }>(
        sql`DELETE FROM ducks RETURNING id`,
        { signal, changes: ['ducks'] },
      );
      expectTypeOf(left).toEqualTypeOf<{ id: number }[]>();
      expect(left).toEqual([{ id: 2 }]);
      expect(await names()).toEqual([]);

      const rows = await duckdb.query(sql`FROM ducks`);
      expectTypeOf(rows).toEqualTypeOf<SqlRow[]>();
    });

    it('does not take what is neither a schema nor options, nor a schema among the options', () => {
      const calls = [
        // @ts-expect-error A typing mistake in an option.
        () => duckdb.query(sql`FROM ducks`, { change: ['ducks'] }),
        // @ts-expect-error The schema is the second argument; the options come third.
        () => duckdb.query(sql`FROM ducks`, { schema: Duck, changes: [] }),
        // @ts-expect-error Without a schema, there is nothing to check.
        () => duckdb.query(sql`FROM ducks`, { validate: 'first' }),
        // @ts-expect-error Plain text could have values pasted in.
        () => duckdb.query('FROM ducks', Duck),
      ];

      expect(calls).toHaveLength(4);
    });

    it("checks only the first row with validate: 'first', and still follows changes", async () => {
      const Named = z.object({ id: z.number(), name: z.string() });
      const names = followNames();
      await names();
      const write = sql`INSERT INTO ducks VALUES (3, 'Pintail', NULL), (4, NULL, NULL) RETURNING id, name`;

      const ducks = await duckdb.query(write, Named, {
        validate: 'first',
        changes: ['ducks'],
      });
      expectTypeOf(ducks).toEqualTypeOf<z.infer<typeof Named>[]>();
      expect(ducks).toEqual([
        { id: 3, name: 'Pintail' },
        { id: 4, name: null },
      ]);
      expect(await names()).toEqual(['Mallard', 'Teal', 'Pintail', null]);

      await expect(
        duckdb.query(sql`FROM ducks ORDER BY id`, Duck, { validate: 'first' }),
      ).rejects.toMatchObject({ code: 'row-changed' });
    });

    it('waits for async checks, but not after the signal aborts or the injector is destroyed', async () => {
      const goOn: (() => void)[] = [];
      const schema = plainStandardSchema(async (value) => {
        await new Promise<void>((resolve) => goOn.push(resolve));
        return { value: value as { name: string } };
      });
      const one = sql`SELECT name FROM ducks WHERE id = 1`;
      const abort = new AbortController();
      const aborted = duckdb.query(one, schema, { signal: abort.signal });
      const waited = duckdb.query(one, schema);
      const left = duckdb.query(one, schema);
      await vi.waitFor(() => expect(goOn).toHaveLength(3));

      abort.abort('left the page');
      await expect(aborted).rejects.toBe('left the page');
      goOn[1]();
      await expect(waited).resolves.toEqual([{ name: 'Mallard' }]);
      injector.destroy();
      await expect(left).rejects.toMatchObject({ code: 'destroyed' });
    });

    it('does not undo a write whose rows are wrong, and the resources show it', async () => {
      const names = followNames();
      await names();

      await expect(
        duckdb.query(
          sql`INSERT INTO ducks VALUES (3, 'Pintail', NULL) RETURNING *`,
          Duck.extend({ ringed_on: z.number() }),
          { changes: ['ducks'] },
        ),
      ).rejects.toBeInstanceOf(SqlRowValidationError);

      expect(await names()).toEqual(['Mallard', 'Teal', 'Pintail']);
    });
  });

  describe('queryArrow()', () => {
    it('gives the table of Arrow, for whole columns', async () => {
      const table = await duckdb.queryArrow(
        sql`SELECT i AS id, i / 2 AS half FROM range(${5000}) t(i) ORDER BY i`,
      );

      expectTypeOf(table).toEqualTypeOf<DuckDBArrowTable>();
      // The real type, through DuckDB-WASM, and not one of ours.
      expectTypeOf(table).toExtend<Table>();
      expect(table.numRows).toBe(5000);
      expect(table.batches.length).toBeGreaterThan(1);
      const half = table.getChild('half')?.toArray();
      expect(half).toBeInstanceOf(Float64Array);
      expect(half).toHaveLength(5000);
      expect(half?.[4999]).toBe(2499.5);
      expect(table.getChild('id')?.toArray()).toBeInstanceOf(BigInt64Array);
    });

    it('fits tableToRows() and tableToColumns(), also without rows', async () => {
      const query = sql`SELECT id, 1.5 AS price, ringed_on FROM ducks WHERE id = ${1}`;
      const table = await duckdb.queryArrow(query);

      expect(tableToRows(table)).toEqual(await duckdb.query(query));
      const columns = [
        { name: 'id', type: 'number' },
        { name: 'price', type: 'number' },
        { name: 'ringed_on', type: 'date' },
      ];
      expect(tableToColumns(table)).toEqual(columns);
      const none = await duckdb.queryArrow(sql`${query} AND false`);
      expect(none.numRows).toBe(0);
      expect(tableToColumns(none)).toEqual(columns);
    });

    it('leaves the values as Arrow has them, as the docs say', async () => {
      const table = await duckdb.queryArrow(
        sql`SELECT 12.34 AS price, 12.34::DOUBLE AS cast_price, INTERVAL 1 DAY AS wait, n
            FROM (VALUES (1), (NULL)) t(n)`,
      );

      expect(String(table.getChild('price')?.get(0))).toBe('1234');
      expect(table.getChild('cast_price')?.toArray()[0]).toBe(12.34);
      // query() refuses this column, and Arrow says only here that there is a NULL.
      expect(table.getChild('wait')).not.toBeNull();
      expect(table.getChild('n')?.get(1)).toBeNull();
      expect(table.getChild('n')?.toArray()).toBeInstanceOf(Int32Array);
      expect(table.getChild('n')?.toArray()[1]).not.toBeNull();
    });

    it('takes its turn, and has the resources follow its changes', async () => {
      const names = followNames();
      await names();
      const wrote = duckdb.exec(sql`DELETE FROM ducks WHERE id = 1`);
      const gone = duckdb.queryArrow(sql`DELETE FROM ducks RETURNING name`, {
        changes: ['ducks'],
      });

      expect(tableToRows(await gone)).toEqual([{ name: 'Teal' }]);
      await wrote;
      expect(await names()).toEqual([]);
    });

    it('rejects as query() does', async () => {
      const query = sql`SELECT nam FROM ducks`;
      const error = await duckdb.queryArrow(query).catch((it: unknown) => it);
      expect(error).toBeInstanceOf(SqlQueryError);
      expect(error).toMatchObject({ candidates: ['name'], query });

      const abort = new AbortController();
      const first = readNames();
      const next = duckdb.queryArrow(sql`DELETE FROM ducks`, {
        signal: abort.signal,
      });
      abort.abort('stopped');
      await expect(next).rejects.toBe('stopped');
      await first;
      expect(await readNames()).toEqual(['Mallard', 'Teal']);

      injector.destroy();
      await expect(duckdb.queryArrow(query)).rejects.toMatchObject({
        code: 'destroyed',
      });
    });

    it('does not take text, nor a schema', () => {
      const calls = [
        // @ts-expect-error Plain text could have values pasted in.
        () => duckdb.queryArrow('FROM ducks'),
        // @ts-expect-error There are no rows to check.
        () => duckdb.queryArrow(sql`FROM ducks`, Duck),
      ];
      expect(calls).toHaveLength(2);
    });
  });

  describe('exec()', () => {
    it('runs a write with values, and gives nothing', async () => {
      const done = duckdb.exec(
        sql`INSERT INTO ducks VALUES (${3}, ${"it's a duck"}, ${'2024-05-03'})`,
      );

      expectTypeOf(done).toEqualTypeOf<Promise<void>>();
      await expect(done).resolves.toBeUndefined();
      expect(await readNames()).toEqual(['Mallard', 'Teal', "it's a duck"]);
      expect(calls.prepared).toHaveLength(1);
      expect(calls.closedStatements).toBe(1);
    });

    it('runs a script, one statement after the other', async () => {
      await duckdb.exec(sql`
        CREATE OR REPLACE TABLE ponds (name VARCHAR); -- the first; and only
        INSERT INTO ponds VALUES ('North; upper'), ('South');
        DELETE FROM ponds WHERE name = 'South';
      `);

      await expect(duckdb.query(sql`FROM ponds`)).resolves.toEqual([
        { name: 'North; upper' },
      ]);
    });

    it.each([
      sql`SELECT 1 AS id, 2 AS id`,
      sql`SELECT INTERVAL 1 DAY AS wait`,
      sql`INSERT INTO ducks (id) VALUES (3) RETURNING id, id`,
    ])('does not mind a result that cannot become rows: $text', async (it) => {
      await expect(duckdb.query(it)).rejects.toBeInstanceOf(SqlResultError);
      await expect(duckdb.exec(it)).resolves.toBeUndefined();
    });

    it('rejects as query() does, with the place in the whole text', async () => {
      const text =
        'DELETE FROM ducks WHERE id = 9; DELETE FROM ducks WHERE nam';

      const error = await duckdb
        .exec({ text, params: [] })
        .catch((thrown: unknown) => thrown);

      expect(error).toBeInstanceOf(SqlQueryError);
      expect(error).toMatchObject({
        kind: 'Binder',
        candidates: ['name'],
        position: text.indexOf('nam'),
        query: { text, params: [] },
      });
      // The next one has its turn.
      await expect(duckdb.exec(sql`SELECT 1`)).resolves.toBeUndefined();
    });

    it('has the resources follow the tables in changes, and no others', async () => {
      const names = followNames();
      await names();

      await duckdb.exec(sql`DELETE FROM ducks WHERE id = ${1}`);
      expect(await names()).toEqual(['Mallard', 'Teal']);

      await duckdb.exec(sql`DELETE FROM ducks WHERE id = ${2}`, {
        changes: ['ducks'],
      });
      expect(await names()).toEqual([]);
    });

    it('waits for its turn, as query() does', async () => {
      const wrote = duckdb.exec(sql`DELETE FROM ducks WHERE id = 1`);
      const read = readNames();
      const wroteAgain = duckdb.exec(sql`DELETE FROM ducks`);
      const readAgain = readNames();

      expect(await read).toEqual(['Teal']);
      expect(await readAgain).toEqual([]);
      await Promise.all([wrote, wroteAgain]);
    });

    it('keeps what a script did before the statement that fails, and runs none after it', async () => {
      const names = followNames();
      await names();

      const error = await duckdb
        .exec(
          sql`
            DELETE FROM ducks WHERE id = 1;
            INSERT INTO missing VALUES (1);
            DELETE FROM ducks WHERE id = 2`,
          { changes: ['ducks'] },
        )
        .catch((thrown: unknown) => thrown);

      expect(error).toMatchObject({
        code: 'query-failed',
        identifier: 'missing',
      });
      expect(await names()).toEqual(['Teal']);
    });

    it('runs nothing of a script with a syntax error, or from DuckDB 2 on what is before it', async () => {
      await expect(
        duckdb.exec(sql`DELETE FROM ducks; DELETE FORM ducks`),
      ).rejects.toMatchObject({ kind: 'Parser' });

      expect(await readNames()).toEqual(IS_DUCKDB_2 ? [] : ['Mallard', 'Teal']);
    });

    it('runs nothing of a script with values, as DuckDB takes them for one statement', async () => {
      await expect(
        duckdb.exec(
          sql`DELETE FROM ducks WHERE id = ${1}; DELETE FROM ducks WHERE id = ${2}`,
        ),
      ).rejects.toMatchObject({
        code: 'query-failed',
        message: expect.stringMatching(/multiple statements/),
        query: { params: [1, 2] },
      });
      expect(await readNames()).toEqual(['Mallard', 'Teal']);

      // One statement may end with a semicolon.
      await duckdb.exec(sql`DELETE FROM ducks WHERE id = ${1};`);
      expect(await readNames()).toEqual(['Teal']);
    });

    it('leaves the transaction of a script open when the script fails', async () => {
      await expect(
        duckdb.exec(
          sql`BEGIN; DELETE FROM ducks WHERE id = 1; DELETE FROM missing; COMMIT`,
        ),
      ).rejects.toMatchObject({ identifier: 'missing' });
      // As the docs warn: this one is in it too, so it goes as well, or fails from DuckDB 2 on.
      const next = duckdb.exec(sql`DELETE FROM ducks`);
      if (IS_DUCKDB_2) {
        await expect(next).rejects.toMatchObject({
          message: expect.stringMatching(/transaction is aborted/),
        });
      } else {
        await next;
        expect(await readNames()).toEqual([]);
      }

      await duckdb.exec(sql`ROLLBACK`);
      expect(await readNames()).toEqual(['Mallard', 'Teal']);
    });

    it('does not start DuckDB when the signal has aborted, nor run when it aborts before its turn', async () => {
      const signal = AbortSignal.abort('stopped');
      const deleteAll = sql`DELETE FROM ducks`;
      await expect(duckdb.exec(deleteAll, { signal })).rejects.toBe('stopped');
      expect(duckdb.status()).toBe('idle');

      const abort = new AbortController();
      const first = readNames();
      const next = duckdb.exec(deleteAll, { signal: abort.signal });
      abort.abort('stopped');
      await expect(next).rejects.toBe('stopped');
      await first;
      expect(await readNames()).toEqual(['Mallard', 'Teal']);
      expect(calls.queries).not.toContain(deleteAll.text);
    });

    it('stops waiting when the signal aborts, though DuckDB finishes the write that it runs', async () => {
      const { db, running } = await setupWorker();
      const names = followNames();
      expect(await names()).toEqual(['Mallard', 'Teal']);
      const abort = new AbortController();

      let answered = false;
      const write = duckdb.exec(
        sql`DELETE FROM ducks WHERE id < (SELECT count(*) FROM range(${slow}::BIGINT) t(i) WHERE sqrt(i) >= 0)`,
        { signal: abort.signal, changes: ['ducks'] },
      );
      await vi.waitFor(() => expect(running).toEqual([counting(slow)]));
      const next = readNames().finally(() => (answered = true));
      abort.abort('left the page');

      await expect(write).rejects.toBe('left the page');
      expect(answered).toBe(false);
      expect(await next).toEqual([]);
      expect(await names()).toEqual([]);
      await db.terminate();
    });
  });

  // Each calls after an `await`, or from a callback, where `inject()` has stopped working.
  describe('outside an injection context', () => {
    interface Route {
      readonly id: string;
    }
    /**
     * What the router does with a `ResolveFn` or a guard, which are functions: it calls them in the
     * injector of the route, and waits. The router itself is not installed here.
     */
    const open = <T>(fn: (route: Route) => Promise<T>, id: string) =>
      runInInjectionContext(injector, () => fn({ id }));
    /** Something else that they wait for first, such as who is signed in. */
    const signedIn = () => new Promise<void>((resolve) => setTimeout(resolve));

    it('gives a resolver its row', async () => {
      const duck = async ({ id }: Route) => {
        const db = inject(DuckDB);
        await signedIn();
        expectNoInjectionContext();
        const [found] = await db.query(
          sql`FROM ducks WHERE id = ${Number(id)}`,
          Duck,
        );
        return found;
      };

      await expect(open(duck, '1')).resolves.toEqual(mallard);
      await expect(open(duck, '9')).resolves.toBeUndefined();
      // The router gives the error to whoever navigated.
      await duckdb.exec(sql`UPDATE ducks SET name = NULL`);
      await expect(open(duck, '1')).rejects.toBeInstanceOf(
        SqlRowValidationError,
      );
    });

    it('lets a guard decide', async () => {
      const exists = async ({ id }: Route) => {
        const db = inject(DuckDB);
        await signedIn();
        expectNoInjectionContext();
        const found = await db.query(sql`FROM ducks WHERE id = ${Number(id)}`);
        return found.length > 0;
      };

      await expect(open(exists, '1')).resolves.toBe(true);
      await expect(open(exists, '9')).resolves.toBe(false);
    });

    it('rejects in a resolver whose route has lost its injector', async () => {
      const left = vi.fn();
      const late = async () => {
        const db = inject(DuckDB);
        await signedIn();
        left();
        await Promise.all([
          expect(db.query(sql`FROM ducks`, Duck)).rejects.toMatchObject({
            code: 'destroyed',
          }),
          expect(db.exec(sql`DELETE FROM ducks`)).rejects.toMatchObject({
            code: 'destroyed',
          }),
        ]);
      };

      const opened = open(late, '1');
      injector.destroy();
      await opened;
      expect(left).toHaveBeenCalled();
      // It did not start DuckDB for nothing.
      expect(calls.connects).toBe(0);
    });

    it('aborts the query of switchMap() when it unsubscribes, and never runs one that waits', async () => {
      const { db, running } = await setupWorker();
      const counts = new Subject<number>();
      const asked: Promise<unknown>[] = [];
      const got: unknown[] = [];
      const check = vi.fn((row: SqlRow) => row['n']);
      const subscription = counts
        .pipe(
          switchMap((count) => {
            expectNoInjectionContext();
            const abort = new AbortController();
            const answer = duckdb.query(
              sql`SELECT count(*) AS n FROM range(${count}::BIGINT) t(i) WHERE sqrt(i) >= 0`,
              check,
              { signal: abort.signal },
            );
            asked.push(answer);
            return from(answer).pipe(finalize(() => abort.abort()));
          }),
        )
        .subscribe((rows) => got.push(rows));

      counts.next(slow);
      await vi.waitFor(() => expect(running).toEqual([counting(slow)]));
      counts.next(2);
      counts.next(3);
      const superseded = { name: 'AbortError' };
      await expect(asked[0]).rejects.toMatchObject(superseded);
      await expect(asked[1]).rejects.toMatchObject(superseded);
      // DuckDB still runs the first, which the last has to wait for.
      expect(got).toEqual([]);
      await asked[2];
      expect(got).toEqual([[3]]);
      expect(running).toEqual([counting(slow), counting(3)]);

      counts.next(slow);
      await vi.waitFor(() => expect(running).toHaveLength(3));
      subscription.unsubscribe();
      await expect(asked[3]).rejects.toMatchObject(superseded);
      // Only the rows of the one that counted were made and checked.
      expect(got).toHaveLength(1);
      expect(check).toHaveBeenCalledTimes(1);
      await db.terminate();
    });

    it('writes and reads in the methods of an NgRx SignalStore', async () => {
      const DucksStore = signalStore(
        withState({ saving: false }),
        withProps(() => ({
          ducks: sqlResource(
            ({ sql, table }) => sql`FROM ${table('ducks')} ORDER BY id`,
            Duck,
            { defaultValue: [] },
          ),
        })),
        withMethods((store, db = inject(DuckDB)) => ({
          async rename(id: number, name: string | null) {
            expectNoInjectionContext();
            patchState(store, { saving: true });
            try {
              const [before] = await db.query(
                sql`FROM ducks WHERE id = ${id}`,
                Duck,
              );
              await db.exec(
                sql`UPDATE ducks SET name = ${name} WHERE id = ${id}`,
                { changes: ['ducks'] },
              );
              return before.name;
            } finally {
              patchState(store, { saving: false });
            }
          },
        })),
      );
      const page = createEnvironmentInjector([DucksStore], injector);
      const store = page.get(DucksStore);
      await settle();
      expect(store.ducks.value()).toHaveLength(2);

      const renamed = store.rename(1, 'Pintail');
      expect(store.saving()).toBe(true);
      await expect(renamed).resolves.toBe('Mallard');
      expect(store.saving()).toBe(false);
      await settle();
      expect(store.ducks.value()[0]).toEqual({ ...mallard, name: 'Pintail' });

      // The name of the query is in the error of a resource too.
      await store.rename(1, null);
      await settle();
      expect(store.ducks.error()).toMatchObject({
        code: 'row-invalid',
        query: { text: 'FROM "ducks" ORDER BY id' },
      });
      await expect(store.rename(1, 'Pintail')).rejects.toBeInstanceOf(
        SqlRowValidationError,
      );

      injector.destroy();
      await expect(store.rename(2, 'Pintail')).rejects.toMatchObject({
        code: 'destroyed',
      });
    });
  });
});
