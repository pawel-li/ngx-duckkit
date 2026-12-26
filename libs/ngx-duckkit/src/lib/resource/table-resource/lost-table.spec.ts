import {
  ApplicationRef,
  EnvironmentInjector,
  createEnvironmentInjector,
  effect,
  signal,
} from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  nodeDuckDB,
  startBlockingDuckDB,
  workerFailure,
} from '../../../testing/node-duckdb';
import { DUCKKIT_ERROR_CODE } from '../../core/errors/constants';
import { DuckkitError } from '../../core/errors/errors';
import { sql } from '../../core/sql/sql';
import { DuckDB, provideDuckDB } from '../../database/duckdb/duckdb';
import { sqlResource } from '../sql-resource/sql-resource';
import { tableResource } from './table-resource';
import { TableResourceOptions } from './types';

vi.setConfig({ testTimeout: 30_000 });

const ducks = new File(['id,item\n1,Teal\n2,Smew\n'], 'ducks.csv');

const settle = () => TestBed.inject(ApplicationRef).whenStable();
/** Waits until what is under way in promises is done, also what no resource waits for. */
const calm = async () => {
  await settle();
  await new Promise((resolve) => setTimeout(resolve, 5));
  await settle();
};

/** A worker that ends takes its connection along, and the temporary tables of that. */
describe('tableResource, when the worker of DuckDB ends', () => {
  let blocking: Awaited<ReturnType<typeof startBlockingDuckDB>>;
  /** Each start of DuckDB, the last one at the end. */
  let starts: ReturnType<typeof start>[];
  /** Which statements DuckDB never answers. */
  let stuck: RegExp | undefined;
  let visible: DocumentVisibilityState;

  beforeAll(async () => {
    blocking = await startBlockingDuckDB();
  });

  function start() {
    const { db, calls } = nodeDuckDB(blocking);
    const failure = workerFailure(db);
    const connect = db.connect;
    db.connect = async () => {
      const connection = await connect();
      const { query } = connection;
      connection.query = (text: string) => {
        if (stuck?.test(text)) calls.queries.push(text);
        // As of a worker that is gone.
        return failure.signal.aborted || stuck?.test(text)
          ? new Promise(() => undefined)
          : (query(text) as never);
      };
      return connection;
    };
    return { db, calls, failure };
  }

  beforeEach(() => {
    starts = [];
    stuck = undefined;
    visible = 'hidden';
    vi.spyOn(document, 'visibilityState', 'get').mockImplementation(
      () => visible,
    );
    TestBed.configureTestingModule({
      providers: [
        provideDuckDB({
          instantiate: async () => {
            starts.push(start());
            return starts[starts.length - 1].db;
          },
        }),
      ],
    });
  });

  afterEach(() => vi.restoreAllMocks());

  const crash = () =>
    starts[starts.length - 1].failure.abort(
      new DuckkitError(DUCKKIT_ERROR_CODE.WORKER_FAILED, 'It crashed.'),
    );
  /** As when another tab ran a database that they share. */
  const closeTab = () =>
    starts[starts.length - 1].failure.abort(
      new DuckkitError(DUCKKIT_ERROR_CODE.TAB_CLOSED, 'It closed.'),
    );

  function create(options: TableResourceOptions = {}) {
    const injector = createEnvironmentInjector(
      [],
      TestBed.inject(EnvironmentInjector),
    );
    const from = signal(1);
    const table = tableResource(() => ducks, { ...options, injector });
    const rows = sqlResource<{ id: number }>(
      ({ sql, chain }) =>
        sql`SELECT id FROM ${chain(table)} WHERE id >= ${from()} ORDER BY id`,
      { injector },
    );
    const statuses: string[] = [];
    effect(() => void statuses.push(rows.status()), { injector });
    const ids = () => rows.value()?.map(({ id }) => id);
    return { injector, from, table, rows, ids, statuses };
  }

  const creates = (at: number) =>
    starts[at].calls.queries.filter((text) => text.startsWith('CREATE TEMP'));
  const select = () => TestBed.inject(DuckDB).query(sql`SELECT 1 AS one`);

  it.each([{ view: false }, { view: true }])(
    'makes the table again once DuckDB has started again, with view: $view',
    async (options) => {
      const { injector, table, ids } = create(options);
      await settle();
      const before = table.value();
      crash();
      await calm();
      // The rows are still on the page. Who asks for others starts DuckDB, and not the table: it
      // may be what DuckDB fails on.
      expect(starts).toHaveLength(1);
      expect([table.value(), ids()]).toEqual([before, [1, 2]]);

      await select();
      await calm();
      expect(starts).toHaveLength(2);
      expect(table.value()).not.toEqual(before);
      expect(ids()).toEqual([1, 2]);
      expect(creates(1)).toHaveLength(1);
      injector.destroy();
      await calm();
      expect(starts[1].calls.files.size).toBe(0);
      expect(
        starts[1].calls.queries.filter((text) => text.startsWith('DROP')),
      ).toHaveLength(1);
    },
  );

  it('has no query fail that starts DuckDB again and wants the table', async () => {
    const { from, ids, statuses } = create();
    await settle();
    crash();
    statuses.length = 0;
    from.set(2);
    await calm();
    expect(starts).toHaveLength(2);
    expect(ids()).toEqual([2]);
    expect(new Set(statuses)).toEqual(new Set(['loading', 'resolved']));
  });

  it('does not try a table again that DuckDB has failed on, but for reload()', async () => {
    stuck = /^CREATE TEMP/;
    const { table, ids } = create();
    TestBed.tick();
    await vi.waitUntil(() => starts[0] && creates(0).length > 0);
    stuck = undefined;
    crash();
    // At once, before the resource has the error.
    await select();
    await calm();
    expect(starts).toHaveLength(2);
    expect(table.error()).toMatchObject({ code: 'worker-failed' });
    expect(creates(1)).toEqual([]);

    expect(table.reload()).toBe(true);
    await calm();
    expect(ids()).toEqual([1, 2]);
  });

  it('makes the table in the next tab, when the one that ran DuckDB closes', async () => {
    visible = 'visible';
    const { table, ids, statuses } = create();
    await settle();
    const before = table.value();
    statuses.length = 0;
    closeTab();
    await calm();
    expect(starts).toHaveLength(2);
    expect(table.value()).not.toEqual(before);
    expect(ids()).toEqual([1, 2]);
    expect(statuses).not.toContain('error');
  });

  it('does not start DuckDB in a tab that nobody looks at', async () => {
    const { from, ids, statuses } = create();
    await settle();
    closeTab();
    await calm();
    expect(starts).toHaveLength(1);
    expect(ids()).toEqual([1, 2]);

    statuses.length = 0;
    from.set(2);
    await calm();
    expect(starts).toHaveLength(2);
    expect(ids()).toEqual([2]);
    expect(statuses).not.toContain('error');
  });

  it('makes the table again in a hidden tab when another query starts a new session', async () => {
    const { table, from, ids, statuses } = create();
    await settle();
    const before = table.value();
    statuses.length = 0;
    closeTab();
    await calm();
    await select();
    await calm();
    expect(starts).toHaveLength(2);
    expect(table.value()).not.toEqual(before);
    expect(creates(1)).toHaveLength(1);

    from.set(2);
    await calm();
    expect(ids()).toEqual([2]);
    expect(statuses).not.toContain('error');
  });

  it('makes the table again after a fast crash and restart before params flushes', async () => {
    const { table, from, ids, statuses } = create();
    await settle();
    const before = table.value();
    statuses.length = 0;
    crash();
    await select();
    await calm();
    expect(starts).toHaveLength(2);
    expect(table.value()).not.toEqual(before);
    expect(creates(1)).toHaveLength(1);

    from.set(2);
    await calm();
    expect(ids()).toEqual([2]);
    expect(statuses).not.toContain('error');
  });

  it('asks the next tab for a table that was being made', async () => {
    stuck = /^CREATE TEMP/;
    const { ids, statuses } = create();
    TestBed.tick();
    await vi.waitUntil(() => starts[0] && creates(0).length > 0);
    stuck = undefined;
    closeTab();
    await calm();
    expect(starts).toHaveLength(2);
    expect(creates(1)).toHaveLength(1);
    expect(ids()).toEqual([1, 2]);
    expect(statuses).not.toContain('error');
  });

  it.each([
    { name: 'the worker has failed', end: crash },
    { name: 'the tab has closed', end: closeTab },
  ])('does not start DuckDB to drop a table after $name', async ({ end }) => {
    const { injector } = create({ view: true });
    await settle();
    end();
    injector.destroy();
    await calm();
    expect(starts).toHaveLength(1);
  });

  it('does not go on to the next tab with a table to drop', async () => {
    const { injector } = create({ view: true });
    await settle();
    stuck = /^DROP/;
    injector.destroy();
    await vi.waitUntil(() =>
      starts[0].calls.queries.some((text) => text.startsWith('DROP')),
    );
    closeTab();
    await calm();
    expect(starts).toHaveLength(1);
  });

  it('drops nothing of a table that went before the next one was made', async () => {
    const { injector } = create();
    await settle();
    crash();
    const started = select();
    injector.destroy();
    await started;
    await calm();
    expect(starts).toHaveLength(2);
    expect(starts[1].calls.queries.join()).not.toMatch(/DROP|CREATE TEMP/);
  });
});
