import {
  ApplicationRef,
  EnvironmentInjector,
  Injector,
  PLATFORM_ID,
  createEnvironmentInjector,
  resource,
  signal,
} from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { nodeDuckDB, startBlockingDuckDB } from '../../../testing/node-duckdb';
import {
  callableStandardSchema,
  plainStandardSchema,
} from '../../../testing/schemas';
import { SqlRow } from '../../core/rows/types';
import { SqlRowValidationError } from '../../core/schema/errors';
import { StandardSchemaV1Result } from '../../core/schema/types';
import { sql, toSqlQuery } from '../../core/sql/sql';
import { SqlQuery } from '../../core/sql/types';
import { DuckDB, provideDuckDB } from '../../database/duckdb/duckdb';
import { QueryOptions } from '../../database/duckdb/types';
import { SqlQueryError } from '../../database/errors/errors';
import { sqlResource } from './sql-resource';
import { SqlResourceQuery } from './types';

interface Duck {
  id: number;
  name: string;
  region: string;
  price: number;
}

/** A schema shaped like Zod's: a class instance whose `parse` method relies on `this`. */
class DuckLabelSchema {
  readonly #prefix = 'Duck: ';

  parse(row: unknown): { label: string } {
    const name = (row as { name?: unknown }).name;
    if (typeof name !== 'string') throw new Error('name must be a string');
    return { label: this.#prefix + name };
  }
}

/** The Standard Schema check behind the schemas below: a string `name` becomes a label. */
function labelDuck(value: unknown): StandardSchemaV1Result<{ label: string }> {
  const name = (value as { name?: unknown }).name;
  return typeof name === 'string'
    ? { value: { label: `Duck: ${name}` } }
    : { issues: [{ message: 'Expected a string', path: [{ key: 'name' }] }] };
}

/** Waits until every resource has finished loading. */
const settle = () => TestBed.inject(ApplicationRef).whenStable();
const create = <T>(factory: () => T): T =>
  TestBed.runInInjectionContext(factory);

describe('sqlResource', () => {
  let blocking: Awaited<ReturnType<typeof startBlockingDuckDB>>;

  beforeAll(async () => {
    blocking = await startBlockingDuckDB();
    blocking.connect().query(`
      CREATE TABLE ducks AS SELECT * FROM (VALUES
        (1, 'Mallard', 'EMEA', 12.50),
        (2, 'Teal', 'EMEA', 7.25),
        (3, 'Wood duck', 'Americas', 20.00),
        (4, 'Mandarin', 'APAC', 30.00)
      ) t(id, name, region, price)`);
  });

  function setup() {
    const engine = nodeDuckDB(blocking);
    TestBed.configureTestingModule({
      providers: [provideDuckDB({ instantiate: async () => engine.db })],
    });
    return engine.calls;
  }

  it('loads the rows of a query', async () => {
    setup();
    const ducks = create(() =>
      sqlResource<Duck>(sql`SELECT * FROM ducks ORDER BY id LIMIT 2`),
    );
    expect(ducks.status()).toBe('loading');

    await settle();

    expect(ducks.status()).toBe('resolved');
    expect(ducks.value()).toEqual([
      { id: 1, name: 'Mallard', region: 'EMEA', price: 12.5 },
      { id: 2, name: 'Teal', region: 'EMEA', price: 7.25 },
    ]);
  });

  it('takes undefined for each option, as if it were left out', async () => {
    setup();
    const ducks = create(() =>
      sqlResource<Duck>(sql`SELECT * FROM ducks ORDER BY id LIMIT 1`, {
        defaultValue: undefined,
        keepPrevious: undefined,
        equal: undefined,
        timeout: undefined,
        injector: undefined,
        debugName: undefined,
      }),
    );
    await settle();

    expect(ducks.error()).toBeUndefined();
    expect(ducks.value()?.map((d) => d.name)).toEqual(['Mallard']);
  });

  it('runs the query again when a signal it reads changes', async () => {
    const calls = setup();
    const region = signal('EMEA');
    const ducks = create(() =>
      sqlResource<Duck>(
        ({ sql }) =>
          sql`SELECT * FROM ducks WHERE region = ${region()} ORDER BY id`,
      ),
    );

    await settle();
    expect(ducks.value()?.map((d) => d.name)).toEqual(['Mallard', 'Teal']);

    region.set('APAC');
    await settle();
    expect(ducks.value()?.map((d) => d.name)).toEqual(['Mandarin']);
    expect(calls.prepared.map((c) => c.params)).toEqual([['EMEA'], ['APAC']]);
  });

  it('does not run the query again when a signal changes but the query does not', async () => {
    const calls = setup();
    const search = signal('Mall');
    const since = signal(new Date(Date.UTC(2026, 0, 1)));
    const ducks = create(() =>
      sqlResource<Duck>(
        ({ sql }) =>
          sql`SELECT * FROM ducks WHERE name ILIKE ${`${search().trim()}%`} AND ${since()} < DATE '2027-01-01'`,
      ),
    );
    await settle();

    // A trailing space, and an equal date in a new Date: the SQL and its values stay the same.
    search.set('Mall ');
    since.set(new Date(Date.UTC(2026, 0, 1)));
    await settle();
    expect(calls.prepared).toHaveLength(1);

    search.set('Te');
    await settle();
    expect(calls.prepared).toHaveLength(2);
    expect(ducks.value()?.map((d) => d.name)).toEqual(['Teal']);
  });

  it('stays idle on the server, where DuckDB-WASM cannot run, and starts no database', async () => {
    const instantiate = vi.fn(async () => nodeDuckDB(blocking).db);
    TestBed.configureTestingModule({
      providers: [
        provideDuckDB({ instantiate }),
        { provide: PLATFORM_ID, useValue: 'server' },
      ],
    });
    const region = signal('EMEA');
    const ducks = create(() =>
      sqlResource<Duck>(
        ({ sql }) => sql`SELECT * FROM ducks WHERE region = ${region()}`,
        { defaultValue: [] },
      ),
    );

    await settle();

    expect(ducks.status()).toBe('idle');
    expect(ducks.value()).toEqual([]);
    expect(instantiate).not.toHaveBeenCalled();
  });

  it('stays idle, and queries nothing, while the query function returns undefined', async () => {
    const calls = setup();
    const region = signal<string | undefined>(undefined);
    const ducks = create(() =>
      sqlResource<Duck>(({ sql }) => {
        const r = region();
        return r ? sql`SELECT * FROM ducks WHERE region = ${r}` : undefined;
      }),
    );

    await settle();
    expect(ducks.status()).toBe('idle');
    expect(ducks.value()).toBeUndefined();
    expect(calls.prepared).toEqual([]);

    region.set('Americas');
    await settle();
    expect(ducks.value()?.map((d) => d.name)).toEqual(['Wood duck']);
  });

  it.each([false, true])(
    'treats null from the query function as undefined, with keepPrevious: %s',
    async (keepPrevious) => {
      const calls = setup();
      const region = signal<string | null>(null);
      const ducks = create(() =>
        sqlResource<Duck>(
          ({ sql }) => {
            const r = region();
            return r ? sql`SELECT * FROM ducks WHERE region = ${r}` : null;
          },
          { keepPrevious, defaultValue: [] },
        ),
      );

      await settle();
      expect(ducks.status()).toBe('idle');
      expect(ducks.error()).toBeUndefined();
      expect(calls.prepared).toEqual([]);

      region.set('Americas');
      await settle();
      expect(ducks.value().map((d) => d.name)).toEqual(['Wood duck']);

      region.set(null);
      await settle();
      expect(ducks.status()).toBe('idle');
      expect(ducks.value()).toEqual([]);
      expect(calls.prepared).toHaveLength(1);

      // The same query again runs again, and the rows from before null are gone.
      region.set('Americas');
      TestBed.tick();
      expect(ducks.status()).toBe('loading');
      expect(ducks.value()).toEqual([]);
      await settle();
      expect(ducks.value().map((d) => d.name)).toEqual(['Wood duck']);
      expect(calls.prepared).toHaveLength(2);
    },
  );

  it('hands the sql tag to the query function, which binds values as parameters', async () => {
    const calls = setup();
    const ducks = create(() =>
      sqlResource(
        ({ sql }) => sql`SELECT name FROM ducks WHERE region = ${'APAC'}`,
      ),
    );

    await settle();

    expect(ducks.value()).toEqual([{ name: 'Mandarin' }]);
    expect(calls.prepared).toEqual([
      { text: 'SELECT name FROM ducks WHERE region = $1', params: ['APAC'] },
    ]);
  });

  it('runs SQL text built at run time when it goes through toSqlQuery', async () => {
    const calls = setup();
    const text = signal<string | undefined>(undefined);
    const result = create(() => sqlResource(() => toSqlQuery(text())));

    await settle();
    expect(result.status()).toBe('idle');

    text.set('SELECT count(*) AS n FROM ducks');
    await settle();
    expect(result.value()).toEqual([{ n: 4 }]);
    expect(calls.queries).toEqual([
      'SET errors_as_json = true',
      'SELECT count(*) AS n FROM ducks',
    ]);
  });

  it('does not compile when the query function returns plain text', () => {
    const region = 'EMEA';
    // A template literal without the tag would paste the value into the SQL text.
    // @ts-expect-error The function form must return a SqlQuery, built with the sql tag.
    const query: SqlResourceQuery = () =>
      `SELECT * FROM ducks WHERE region = '${region}'`;
    expect(query).toBeTypeOf('function');
  });

  it('does not compile when the query itself is plain text', () => {
    const region = 'EMEA';
    // @ts-expect-error Plain text could have values pasted in, as here.
    const query: SqlResourceQuery = `SELECT * FROM ducks WHERE region = '${region}'`;
    expect(query).toBeTypeOf('string');
    expectTypeOf<string>().not.toExtend<Parameters<DuckDB['query']>[0]>();
  });

  it('goes into the error state with the DuckDB error', async () => {
    setup();
    const ducks = create(() => sqlResource(sql`SELECT * FROM geese`));

    await settle();

    expect(ducks.status()).toBe('error');
    expect(ducks.error()).toBeInstanceOf(SqlQueryError);
    expect(ducks.error()).toMatchObject({
      code: 'query-failed',
      kind: 'Catalog',
      identifier: 'geese',
      message: expect.stringMatching(/Table with name geese does not exist/),
    });
    expect(ducks.hasValue()).toBe(false);
  });

  it('goes into the error state for what cannot be a value, until it can', async () => {
    setup();
    const day = signal(new Date('soon'));
    const found = create(() =>
      sqlResource<{ day: number }>(
        ({ sql }) => sql`SELECT ${day()}::DATE AS day`,
        { defaultValue: [] },
      ),
    );
    await settle();

    expect(found.status()).toBe('error');
    expect(found.error()?.message).toContain('A Date in the query is invalid');

    day.set(new Date(0));
    await settle();
    expect(found.error()).toBeUndefined();
    expect(found.value()).toEqual([{ day: 0 }]);
  });

  it('goes into the error state when a parser function throws', async () => {
    setup();
    const ducks = create(() =>
      sqlResource(sql`SELECT name FROM ducks`, (row) => {
        if (row['name'] === 'Teal') throw new Error('Teal is not allowed');
        return row['name'] as string;
      }),
    );

    await settle();

    expect(ducks.status()).toBe('error');
    expect(ducks.error()?.message).toBe('Teal is not allowed');
  });

  it('checks each row with a schema passed as the second argument, and takes its type', async () => {
    setup();
    const ducks = create(() =>
      sqlResource(
        ({ sql }) =>
          sql`SELECT name FROM ducks WHERE region = ${'EMEA'} ORDER BY id`,
        new DuckLabelSchema(),
      ),
    );

    await settle();

    expectTypeOf(ducks.value()).toEqualTypeOf<
      { label: string }[] | undefined
    >();
    expect(ducks.value()).toEqual([
      { label: 'Duck: Mallard' },
      { label: 'Duck: Teal' },
    ]);
  });

  it('goes into the error state when the schema rejects a row', async () => {
    setup();
    const ducks = create(() =>
      sqlResource(sql`SELECT 1 AS name`, new DuckLabelSchema()),
    );

    await settle();

    expect(ducks.status()).toBe('error');
    expect(ducks.error()?.message).toBe('name must be a string');
  });

  it('maps each row with a function passed as the second argument', async () => {
    setup();
    const limit = signal(2);
    const names = create(() =>
      sqlResource(
        ({ sql }) => sql`SELECT name FROM ducks ORDER BY id LIMIT ${limit()}`,
        (row) => String(row['name']),
      ),
    );

    await settle();
    expectTypeOf(names.value()).toEqualTypeOf<string[] | undefined>();
    expect(names.value()).toEqual(['Mallard', 'Teal']);

    limit.set(1);
    await settle();
    expect(names.value()).toEqual(['Mallard']);
  });

  it('takes the options as the third argument after a parser', async () => {
    setup();
    const ducks = create(() =>
      sqlResource(
        sql`SELECT name FROM ducks ORDER BY id LIMIT 1`,
        new DuckLabelSchema(),
        { defaultValue: [] },
      ),
    );

    expectTypeOf(ducks.value()).toEqualTypeOf<{ label: string }[]>();
    expect(ducks.value()).toEqual([]);

    await settle();
    expect(ducks.value()).toEqual([{ label: 'Duck: Mallard' }]);
  });

  it('treats a plain object with a parse method as a schema', async () => {
    setup();
    const shout = {
      suffix: '!',
      parse(row: SqlRow) {
        return `${row['name']}${this.suffix}`;
      },
    };
    const names = create(() =>
      sqlResource(sql`SELECT name FROM ducks ORDER BY id LIMIT 1`, shout),
    );

    await settle();

    expect(names.value()).toEqual(['Mallard!']);
  });

  it('checks each row with a Standard Schema that is a plain object, as Valibot schemas are', async () => {
    setup();
    const ducks = create(() =>
      sqlResource(
        ({ sql }) =>
          sql`SELECT name FROM ducks WHERE region = ${'EMEA'} ORDER BY id`,
        plainStandardSchema(labelDuck),
      ),
    );

    await settle();

    expectTypeOf(ducks.value()).toEqualTypeOf<
      { label: string }[] | undefined
    >();
    expect(ducks.value()).toEqual([
      { label: 'Duck: Mallard' },
      { label: 'Duck: Teal' },
    ]);
  });

  it('uses the Standard Schema of a schema that is a function, as ArkType schemas are', async () => {
    setup();
    const schema = callableStandardSchema(labelDuck);
    const ducks = create(() =>
      sqlResource(sql`SELECT name FROM ducks ORDER BY id LIMIT 1`, schema),
    );
    const bad = create(() => sqlResource(sql`SELECT 1 AS name`, schema));

    await settle();

    // Calling the schema would also return its errors; the row type leaves them out.
    expectTypeOf(ducks.value()).toEqualTypeOf<
      { label: string }[] | undefined
    >();
    expect(ducks.value()).toEqual([{ label: 'Duck: Mallard' }]);
    expect(bad.status()).toBe('error');
    expect(bad.error()).toBeInstanceOf(SqlRowValidationError);
    expect(bad.error()).toMatchObject({
      index: 0,
      issues: [{ message: 'Expected a string', path: [{ key: 'name' }] }],
      message: 'rows[0] does not match the schema: name: Expected a string',
    });
  });

  it('waits for a Standard Schema with async checks', async () => {
    setup();
    const schema = plainStandardSchema(async (value: unknown) =>
      labelDuck(value),
    );
    const ducks = create(() =>
      sqlResource(sql`SELECT name FROM ducks ORDER BY id LIMIT 2`, schema, {
        defaultValue: [],
      }),
    );
    const bad = create(() => sqlResource(sql`SELECT 1 AS name`, schema));

    await settle();

    expectTypeOf(ducks.value()).toEqualTypeOf<{ label: string }[]>();
    expect(ducks.value()).toEqual([
      { label: 'Duck: Mallard' },
      { label: 'Duck: Teal' },
    ]);
    expect(bad.error()).toBeInstanceOf(SqlRowValidationError);
  });

  it('does not take a parser among the options', () => {
    const call = () =>
      sqlResource(sql`SELECT 1`, {
        // @ts-expect-error The parser is the second argument; the options come third.
        parse: plainStandardSchema(labelDuck),
        defaultValue: [],
      });

    expect(call).toBeTypeOf('function');
  });

  it('holds the default value while loading', async () => {
    setup();
    const ducks = create(() =>
      sqlResource<Duck>(sql`SELECT * FROM ducks`, { defaultValue: [] }),
    );

    expect(ducks.value()).toEqual([]);
    await settle();
    expect(ducks.value()).toHaveLength(4);
  });

  it('picks up new data on reload()', async () => {
    setup();
    const connection = await TestBed.inject(DuckDB).connection();
    // The database is shared by the whole file, so start from an empty table even on a retry.
    await connection.query('CREATE OR REPLACE TABLE sightings (duck VARCHAR)');
    const count = create(() =>
      sqlResource<{ n: number }>(sql`SELECT count(*) AS n FROM sightings`),
    );
    await settle();
    expect(count.value()).toEqual([{ n: 0 }]);

    await connection.query(
      `INSERT INTO sightings VALUES ('Mallard'), ('Teal')`,
    );
    count.reload();
    await settle();

    expect(count.value()).toEqual([{ n: 2 }]);
  });

  it('calls equal only with two row arrays, never the undefined default', async () => {
    setup();
    const equal = vi.fn((a: SqlRow[], b: SqlRow[]) => a.length === b.length);
    const ducks = create(() => sqlResource(sql`SELECT 1 AS a`, { equal }));

    await settle();
    ducks.reload();
    await settle();

    expect(ducks.value()).toEqual([{ a: 1 }]);
    for (const [a, b] of equal.mock.calls) {
      expect(Array.isArray(a) && Array.isArray(b)).toBe(true);
    }
  });

  it('chains off another resource through the params context', async () => {
    setup();
    const favourite = create(() => resource({ loader: async () => 'APAC' }));
    const ducks = create(() =>
      sqlResource<Duck>(
        ({ chain, sql }) =>
          sql`SELECT * FROM ducks WHERE region = ${chain(favourite)}`,
      ),
    );

    await settle();

    expect(ducks.value()?.map((d) => d.name)).toEqual(['Mandarin']);
  });

  it('can be created outside an injection context only with an injector', async () => {
    setup();
    expect(() => sqlResource(sql`SELECT 1`)).toThrow(/injection context/);

    const one = sqlResource(sql`SELECT 1 AS a`, {
      injector: TestBed.inject(Injector),
    });
    await settle();

    expect(one.value()).toEqual([{ a: 1 }]);
  });

  it('returns to idle when destroyed', async () => {
    setup();
    const ducks = create(() => sqlResource(sql`SELECT 1 AS a`));
    await settle();

    ducks.destroy();

    expect(ducks.status()).toBe('idle');
    expect(ducks.value()).toBeUndefined();
  });

  it('narrows value() with hasValue(), and gives read-only views', async () => {
    setup();
    const ducks = create(() => sqlResource<Duck>(sql`SELECT * FROM ducks`));
    const view = ducks.asReadonly();
    expect(ducks.hasValue()).toBe(false);
    expect(ducks.snapshot()).toEqual({ status: 'loading', value: undefined });

    await settle();

    expectTypeOf(ducks.value()).toEqualTypeOf<Duck[] | undefined>();
    if (ducks.hasValue()) expectTypeOf(ducks.value()).toEqualTypeOf<Duck[]>();
    expect(view.value()).toHaveLength(4);
    expect(ducks.snapshot()).toEqual({
      status: 'resolved',
      value: view.value(),
    });
  });

  it('throws from value() in the error state, and reload() tries again', async () => {
    setup();
    const connection = await TestBed.inject(DuckDB).connection();
    await connection.query('DROP TABLE IF EXISTS late');
    const late = create(() => sqlResource(sql`SELECT * FROM late`));

    await settle();

    expect(() => late.value()).toThrow(/late/);
    expect(late.hasValue()).toBe(false);
    expect(late.snapshot()).toEqual({ status: 'error', error: late.error() });

    await connection.query('CREATE TABLE late AS SELECT 1 AS a');
    expect(late.reload()).toBe(true);
    await settle();

    expect(late.error()).toBeUndefined();
    expect(late.value()).toEqual([{ a: 1 }]);
  });

  it('reloads only once it has loaded, not while idle or loading', async () => {
    const calls = setup();
    const on = signal(false);
    const one = create(() =>
      sqlResource(({ sql }) => (on() ? sql`SELECT ${1} AS a` : undefined)),
    );

    expect(one.reload()).toBe(false);
    on.set(true);
    TestBed.tick();
    expect(one.reload()).toBe(false);
    await settle();
    expect(calls.prepared).toHaveLength(1);

    expect(one.reload()).toBe(true);
    expect(one.status()).toBe('reloading');
    expect(one.isLoading()).toBe(true);
    await settle();
    expect(calls.prepared).toHaveLength(2);
  });

  it('holds rows from set() and update() as local, until the next load', async () => {
    setup();
    const ducks = create(() =>
      sqlResource<{ a: number }>(sql`SELECT 1 AS a`, { defaultValue: [] }),
    );

    // While loading: the rows of the query must not replace these.
    ducks.set([{ a: 2 }]);
    await settle();
    expect(ducks.status()).toBe('local');
    expect(ducks.value()).toEqual([{ a: 2 }]);

    ducks.update((rows) => [...rows, { a: 3 }]);
    expect(ducks.value()).toEqual([{ a: 2 }, { a: 3 }]);

    ducks.reload();
    await settle();
    expect(ducks.status()).toBe('resolved');
    expect(ducks.value()).toEqual([{ a: 1 }]);
  });

  it('does not run a query that is destroyed while it waits its turn', async () => {
    const calls = setup();
    await TestBed.inject(DuckDB).connection();
    const first = create(() => sqlResource(sql`SELECT ${1} AS a`));
    const second = create(() => sqlResource(sql`SELECT ${2} AS b`));
    TestBed.tick();

    second.destroy();
    await settle();

    expect(first.value()).toEqual([{ a: 1 }]);
    expect(second.status()).toBe('idle');
    expect(calls.prepared.map((p) => p.text)).toEqual(['SELECT 1 AS a']);
  });

  it('is destroyed together with the injector it was given', async () => {
    setup();
    const injector = createEnvironmentInjector(
      [],
      TestBed.inject(EnvironmentInjector),
    );
    const one = sqlResource(sql`SELECT 1 AS a`, { injector });
    await settle();

    injector.destroy();

    expect(one.status()).toBe('idle');
    expect(one.value()).toBeUndefined();
  });
});

describe('sqlResource with a slow database', () => {
  interface Pending {
    query: SqlQuery;
    signal: AbortSignal | undefined;
    resolve(rows: SqlRow[]): void;
  }

  it('aborts the running query, and drops its result, when a newer query starts', async () => {
    const pending: Pending[] = [];
    const query = (q: SqlQuery, options?: QueryOptions) =>
      new Promise<SqlRow[]>((resolve) =>
        pending.push({ query: q, signal: options?.signal, resolve }),
      );
    TestBed.configureTestingModule({
      providers: [{ provide: DuckDB, useValue: { query } }],
    });

    const id = signal(1);
    const duck = create(() =>
      sqlResource(({ sql }) => sql`SELECT * FROM ducks WHERE id = ${id()}`),
    );
    TestBed.tick();
    expect(pending).toHaveLength(1);

    id.set(2);
    TestBed.tick();
    expect(pending).toHaveLength(2);
    expect(pending[0].signal?.aborted).toBe(true);

    pending[0].resolve([{ id: 1 }]);
    pending[1].resolve([{ id: 2 }]);
    await settle();

    expect(duck.value()).toEqual([{ id: 2 }]);
    expect(pending.map((p) => p.query.params)).toEqual([[1], [2]]);
  });

  it('exposes non-throwing safeValue on sqlResource(), first(), scalar(), and asReadonly()', async () => {
    const query = vi.fn<
      (q: SqlQuery, options?: QueryOptions) => Promise<SqlRow[]>
    >(async (q) => {
      if (q.text.includes('FAIL')) throw new Error('boom');
      return [{ n: 42 }];
    });
    TestBed.configureTestingModule({
      providers: [{ provide: DuckDB, useValue: { query } }],
    });
    const mode = signal<'ok' | 'fail'>('ok');
    const all = create(() =>
      sqlResource<{ n: number }>(
        ({ sql }) =>
          mode() === 'fail' ? sql`SELECT FAIL` : sql`SELECT ${1} AS n`,
        { defaultValue: [] },
      ),
    );
    const first = create(() =>
      sqlResource.first<{ n: number }>(
        ({ sql }) =>
          mode() === 'fail' ? sql`SELECT FAIL` : sql`SELECT ${1} AS n`,
        { defaultValue: { n: 0 } },
      ),
    );
    const scalar = create(() =>
      sqlResource.scalar<number>(
        ({ sql }) =>
          mode() === 'fail' ? sql`SELECT FAIL` : sql`SELECT ${1} AS n`,
        { defaultValue: -1 },
      ),
    );
    const ro = all.asReadonly();
    expect(all.asReadonly()).toBe(ro);

    await settle();
    expect(all.safeValue()).toEqual([{ n: 42 }]);
    expect(ro.safeValue()).toEqual([{ n: 42 }]);
    expect(first.safeValue()).toEqual({ n: 42 });
    expect(scalar.safeValue()).toBe(42);

    mode.set('fail');
    await settle();
    expect(all.status()).toBe('error');
    expect(() => all.value()).toThrow('boom');
    expect(all.safeValue()).toEqual([]);
    expect(ro.safeValue()).toEqual([]);
    expect(first.safeValue()).toEqual({ n: 0 });
    expect(scalar.safeValue()).toBe(-1);
  });

  it('supports sql.join() inside the sqlResource query callback', async () => {
    const seen: SqlQuery[] = [];
    const query = async (q: SqlQuery) => {
      seen.push(q);
      return [];
    };
    TestBed.configureTestingModule({
      providers: [{ provide: DuckDB, useValue: { query } }],
    });
    create(() =>
      sqlResource(({ sql }) => {
        const filters = [sql`a = ${1}`, sql`b = ${'x'}`];
        return sql`SELECT * FROM t WHERE ${sql.join(filters, sql` AND `)}`;
      }),
    );
    await settle();
    expect(seen[0]).toMatchObject({
      text: 'SELECT * FROM t WHERE a = ? AND b = ?',
      params: [1, 'x'],
    });
  });
});
