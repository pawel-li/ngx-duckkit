import { ApplicationRef, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { nodeDuckDB, startBlockingDuckDB } from '@ngx-duckkit/testing';
import { DuckDB, provideDuckDB, sql } from 'ngx-duckkit';
import { sqlRunner } from './runner';

describe('sqlRunner', () => {
  let blocking: Awaited<ReturnType<typeof startBlockingDuckDB>>;
  beforeAll(async () => {
    blocking = await startBlockingDuckDB();
  });

  let calls: ReturnType<typeof nodeDuckDB>['calls'];
  beforeEach(() => {
    const node = nodeDuckDB(blocking);
    calls = node.calls;
    TestBed.configureTestingModule({
      providers: [
        provideDuckDB({
          instantiate: async () => node.db,
          init: ({ connection }) =>
            connection.query('CREATE OR REPLACE TABLE ducks (name VARCHAR)'),
        }),
      ],
    });
  });

  const settled = () => TestBed.inject(ApplicationRef).whenStable();
  const create = (limit?: () => number | undefined) =>
    TestBed.runInInjectionContext(() => sqlRunner({ limit }));

  it('is idle, and does not start DuckDB, until something runs', async () => {
    const runner = create();
    await settled();

    expect(runner.rows.status()).toBe('idle');
    expect(runner.error()).toBeUndefined();
    expect(calls.connects).toBe(0);
  });

  it('runs text, and the next text after it', async () => {
    const runner = create();
    runner.run('SELECT 1 AS n');
    await settled();
    expect(runner.rows.value()).toEqual([{ n: 1 }]);

    runner.run({ text: 'SELECT 2 AS n', from: 10 });
    await settled();
    expect(runner.rows.value()).toEqual([{ n: 2 }]);
  });

  it('runs the same text again, so that a second INSERT inserts', async () => {
    const runner = create();
    for (let i = 0; i < 2; i++) {
      runner.run("INSERT INTO ducks VALUES ('Mallard')");
      await settled();
    }
    const rows = await TestBed.inject(DuckDB).query(sql`FROM ducks`);
    expect(rows).toHaveLength(2);
  });

  it('ignores blank text, and keeps the rows it has', async () => {
    const runner = create();
    runner.run('SELECT 1 AS n');
    await settled();
    runner.run(' -- nothing\n;');
    await settled();
    expect(runner.rows.value()).toEqual([{ n: 1 }]);
  });

  it('limits the rows, and says so; a new limit runs the query again', async () => {
    const limit = signal<number | undefined>(3);
    const runner = create(limit);
    runner.run('SELECT i FROM range(5) t(i)');
    await settled();
    expect(runner.rows.value()).toHaveLength(3);
    expect(runner.limited()).toBe(true);

    limit.set(10);
    await settled();
    expect(runner.rows.value()).toHaveLength(5);
    expect(runner.limited()).toBe(false);
  });

  it('does not run a statement that writes again when the limit changes', async () => {
    const limit = signal<number | undefined>(3);
    const runner = create(limit);
    runner.run("INSERT INTO ducks VALUES ('Teal'); FROM ducks");
    await settled();
    limit.set(10);
    await settled();
    const rows = await TestBed.inject(DuckDB).query(sql`FROM ducks`);
    expect(rows).toHaveLength(1);
  });

  it.each([undefined, 100])(
    'gives the place of an error in the editor, with the limit %s',
    async (limit) => {
      const runner = create(() => limit);
      const text = 'SELECT 1;\nSELECT nope\nFROM ducks';
      runner.run({ text, from: 20 });
      await settled();

      expect(runner.error()?.position).toBe(20 + text.indexOf('nope'));
      expect(runner.error()?.message).toContain('"nope" not found');
      // The line DuckDB points at would show the limit we added.
      expect(runner.error()?.message).not.toContain('LINE');
      expect(runner.limited()).toBe(false);
    },
  );

  it('runs several statements, and gives the rows of the last one', async () => {
    const runner = create(() => 2);
    runner.run(`
      SELECT 'first' AS n;
      INSERT INTO ducks VALUES ('Teal'), ('Eider'), ('Smew');
      SELECT name AS n FROM ducks ORDER BY name;`);
    await settled();
    expect(runner.rows.value()).toEqual([{ n: 'Eider' }, { n: 'Smew' }]);
  });

  it('stops at the statement that fails, and gives its place', async () => {
    const runner = create();
    const text = "SELECT 1; SELECT nope; INSERT INTO ducks VALUES ('Teal')";
    runner.run(text);
    await settled();
    expect(runner.error()?.position).toBe(text.indexOf('nope'));
    expect(await TestBed.inject(DuckDB).query(sql`FROM ducks`)).toEqual([]);
  });

  it('drops the result of a query when a newer one starts', async () => {
    const runner = create();
    runner.run('SELECT 1 AS n');
    TestBed.tick();
    runner.run('SELECT 2 AS n');
    await settled();
    expect(runner.rows.value()).toEqual([{ n: 2 }]);
  });

  it('clears the error once a query works', async () => {
    const runner = create();
    runner.run('SELEC 1');
    await settled();
    expect(runner.error()?.message).toContain('syntax error');

    runner.run('SELECT 1 AS n');
    await settled();
    expect(runner.error()).toBeUndefined();
    expect(runner.rows.value()).toEqual([{ n: 1 }]);
  });

  it('gives errors that have no place in the text', async () => {
    const runner = create();
    runner.run("SELECT INTERVAL '1 month' AS i");
    await settled();
    expect(runner.error()?.message).toBeTruthy();
    expect(runner.error()?.position).toBeUndefined();
  });

  it('needs an injection context, or an injector', () => {
    expect(() => sqlRunner()).toThrow(/injection context/);
  });
});
