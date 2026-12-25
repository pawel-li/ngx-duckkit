import { TestBed } from '@angular/core/testing';
import { DuckDB, sql } from 'ngx-duckkit';
import {
  DuckDBTestingController,
  provideDuckDBStub,
} from 'ngx-duckkit/testing';
import { ShowDownload } from './show-download';

describe('ShowDownload', () => {
  function setup() {
    TestBed.configureTestingModule({
      providers: [provideDuckDBStub()],
    });
    const fixture = TestBed.createComponent(ShowDownload);
    const page: HTMLElement = fixture.nativeElement;
    TestBed.tick();
    return {
      stub: TestBed.inject(DuckDBTestingController),
      duckdb: TestBed.inject(DuckDB),
      text: () => {
        TestBed.tick();
        return page.textContent.replace(/\s+/g, ' ').trim();
      },
      bar: () => page.querySelector('progress'),
    };
  }

  it('shows a bar when it knows how large the file is', async () => {
    const { stub, duckdb, text, bar } = setup();
    expect(text()).toBe('Start DuckDB');
    const query = duckdb.query(sql`SELECT 1`);
    expect(text()).toBe('Loading DuckDB…');
    expect(bar()).toBeNull();

    stub.setDownload({ loaded: 9e6, total: 36e6 });
    expect(text()).toBe('Loading DuckDB…');
    expect(bar()?.position).toBe(0.25);
    expect(bar()?.ariaLabel).toBe('Loading DuckDB');

    stub.expectOne('SELECT 1').flush([]);
    await query;
    expect(text()).toBe('DuckDB is ready');
  });

  it('shows the megabytes when it does not', () => {
    const { stub, duckdb, text, bar } = setup();
    void duckdb.query(sql`SELECT 1`);
    stub.setDownload({ loaded: 12_345_678, total: undefined });
    expect(text()).toBe('Loading DuckDB… 12 MB');
    expect(bar()).toBeNull();
  });
});
