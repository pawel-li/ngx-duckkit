import { TestBed } from '@angular/core/testing';
import { DuckDB, sql } from 'ngx-duckkit';
import { provideDuckDBTesting } from 'ngx-duckkit/testing';
import { AppRows } from './app-rows';

it('counts the rows of the signal, and again when there is one more', async () => {
  TestBed.configureTestingModule({
    providers: [provideDuckDBTesting()],
  });
  const fixture = TestBed.createComponent(AppRows);
  const page: HTMLElement = fixture.nativeElement;
  const lines = () =>
    Array.from(page.querySelectorAll('li')).map((line) =>
      line.textContent?.replace(/\s+/g, ' ').trim(),
    );
  await fixture.whenStable();
  expect(lines()).toEqual([
    'Smew: 3 a day (days: 1)',
    'Teal: 9.5 a day (days: 2)',
  ]);

  page.querySelectorAll('button')[1].click();
  TestBed.tick();
  // The old totals stay until the new ones are here.
  expect(lines()).toHaveLength(2);
  await fixture.whenStable();
  expect(lines()).toEqual([
    'Smew: 2 a day (days: 2)',
    'Teal: 9.5 a day (days: 2)',
  ]);

  fixture.destroy();
  const tables = sql`SELECT table_name FROM duckdb_tables()`;
  expect(await TestBed.inject(DuckDB).query(tables)).toEqual([]);
});
