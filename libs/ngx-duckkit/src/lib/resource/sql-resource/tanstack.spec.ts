import { ApplicationRef, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  QueryClient,
  injectQuery,
  onlineManager,
  provideTanStackQuery,
} from '@tanstack/angular-query';
import {
  NodeDuckDBCalls,
  nodeDuckDB,
  startBlockingDuckDB,
} from '../../../testing/node-duckdb';
import { sql, toSqlQuery } from '../../core/sql/sql';
import { DuckDB, provideDuckDB } from '../../database/duckdb/duckdb';
import { SqlQueryError } from '../../database/duckdb/errors';

// DuckDB.query() as the query function of TanStack Query, set up as docs/guide/tanstack-query.md
// says.
describe('DuckDB with TanStack Query', () => {
  let calls: NodeDuckDBCalls;
  let client: QueryClient;
  const settle = () => TestBed.inject(ApplicationRef).whenStable();

  beforeAll(() => startBlockingDuckDB(), 30_000);

  beforeEach(async () => {
    const node = nodeDuckDB(await startBlockingDuckDB());
    calls = node.calls;
    client = new QueryClient({
      defaultOptions: { queries: { networkMode: 'always', retry: false } },
    });
    TestBed.configureTestingModule({
      providers: [
        provideDuckDB({ instantiate: async () => node.db }),
        provideTanStackQuery(() => client),
      ],
    });
  });

  afterEach(() => {
    onlineManager.setOnline(true);
    client.clear();
  });

  const range = (count: () => number) =>
    TestBed.runInInjectionContext(() => {
      const duckdb = TestBed.inject(DuckDB);
      return injectQuery(() => ({
        queryKey: ['range', count()] as const,
        queryFn: ({ queryKey: [, end], signal }) =>
          duckdb.query<{ i: number }>(
            sql`SELECT i FROM range(5) t(i) WHERE i < ${end}`,
            { signal },
          ),
        staleTime: Infinity,
      }));
    });

  it('caches each key, and runs the SQL again once it is invalidated', async () => {
    const count = signal(1);
    const query = range(count);
    await settle();
    expect(query.data()).toEqual([{ i: 0 }]);

    count.set(2);
    await settle();
    expect(query.data()).toHaveLength(2);

    count.set(1);
    await settle();
    expect(query.data()).toHaveLength(1);
    expect(calls.prepared).toHaveLength(2);

    await client.invalidateQueries({ queryKey: ['range'] });
    expect(calls.prepared).toHaveLength(3);
  });

  it('runs without a network', async () => {
    onlineManager.setOnline(false);
    const query = range(signal(3));
    await settle();
    expect(query.data()).toHaveLength(3);
  });

  it('gives the error of SQL that is wrong at once', async () => {
    const duckdb = TestBed.inject(DuckDB);
    const query = TestBed.runInInjectionContext(() =>
      injectQuery(() => ({
        queryKey: ['wrong'],
        queryFn: () => duckdb.query(toSqlQuery('SELEC 1')),
      })),
    );
    await settle();
    expect(query.error()).toBeInstanceOf(SqlQueryError);
    expect(calls.queries.filter((text) => text === 'SELEC 1')).toHaveLength(1);
  });
});
