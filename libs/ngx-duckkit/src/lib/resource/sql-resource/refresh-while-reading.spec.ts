import { ApplicationRef, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { nodeDuckDB, startBlockingDuckDB } from '../../../testing/node-duckdb';
import { DuckDB, provideDuckDB } from '../../database/duckdb/duckdb';
import { sqlResource } from './sql-resource';

it('refreshes while reads are replaced over and over, and ends with the new rows', async () => {
  const blocking = await startBlockingDuckDB();
  let version = 0;
  TestBed.configureTestingModule({
    providers: [
      provideDuckDB({
        instantiate: async () => nodeDuckDB(blocking).db,
        tables: {
          ducks: async () => ({
            data: new TextEncoder().encode(
              `v,n\n${++version},1\n${version},2\n`,
            ),
            format: 'csv' as const,
          }),
        },
      }),
    ],
  });
  const duckdb = TestBed.inject(DuckDB);
  const app = TestBed.inject(ApplicationRef);
  const min = signal(0);
  const ducks = TestBed.runInInjectionContext(() =>
    sqlResource<{ v: number; big: number }>(
      ({ sql, table }) =>
        sql`SELECT v, (SELECT count(*) FROM range(200000)) AS big FROM ${table('ducks')} WHERE n > ${min()}`,
    ),
  );
  await app.whenStable();
  for (let i = 1; i <= 15; i++) {
    const refreshed = duckdb.refresh('ducks');
    min.set(i % 2);
    TestBed.tick();
    await Promise.resolve();
    min.set(0);
    TestBed.tick();
    await refreshed;
  }
  await app.whenStable();
  expect(ducks.error()).toBeUndefined();
  expect(version).toBe(16);
  expect(ducks.value()?.map((it) => it.v)).toEqual([16, 16]);
}, 30_000);
