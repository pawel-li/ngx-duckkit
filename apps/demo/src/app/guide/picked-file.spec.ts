import { TestBed } from '@angular/core/testing';
import { DuckDB, sql } from 'ngx-duckkit';
import { provideDuckDBTesting } from 'ngx-duckkit/testing';
import { PickedFile } from './picked-file';

it('shows what is in the file, and drops its table in the end', async () => {
  TestBed.configureTestingModule({
    providers: [provideDuckDBTesting()],
  });
  const fixture = TestBed.createComponent(PickedFile);
  const page: HTMLElement = fixture.nativeElement;
  const { file } = fixture.componentInstance;

  file.set(new File(['duck,price\nTeal,7.25\nSmew,12.5'], 'a.csv'));
  await fixture.whenStable();
  const cells = Array.from(page.querySelectorAll('td'));
  expect(cells.map((cell) => cell.textContent)).toEqual([
    ...['duck', 'VARCHAR', 'Smew', 'Teal'],
    ...['price', 'DOUBLE', '7.25', '12.5'],
  ]);

  file.set(new File([], 'empty.csv'));
  await fixture.whenStable();
  expect(page.querySelector('[role=alert]')?.textContent).toContain(
    'the file is empty',
  );
  expect(page.querySelector('table')).toBeNull();

  file.set(new File(['a\n1'], 'b.csv'));
  await fixture.whenStable();
  expect(page.querySelectorAll('td')).toHaveLength(4);

  fixture.destroy();
  const tables = sql`SELECT table_name FROM duckdb_tables()`;
  expect(await TestBed.inject(DuckDB).query(tables)).toEqual([]);
});
