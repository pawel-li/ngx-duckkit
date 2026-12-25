import { TestBed } from '@angular/core/testing';
import {
  DUCKKIT_ERROR_CODE,
  DuckDB,
  DuckkitError,
} from 'ngx-duckkit';
import {
  DuckDBTestingController,
  provideDuckDBStub,
} from 'ngx-duckkit/testing';
import { TimeLimit } from './time-limit';

describe('TimeLimit', () => {
  it('offers to start again after the timeout', async () => {
    TestBed.configureTestingModule({
      providers: [provideDuckDBStub()],
    });
    const fixture = TestBed.createComponent(TimeLimit);
    const duckdb = TestBed.inject(DuckDBTestingController);
    const page: HTMLElement = fixture.nativeElement;
    fixture.detectChanges();
    duckdb.expectOne('sum(').flush([{ total: 7 }]);
    await fixture.whenStable();
    expect(page.textContent).toContain('Total: 7');

    fixture.componentInstance.size.set(5);
    fixture.detectChanges();
    duckdb
      .expectOne('sum(')
      .error(
        new DuckkitError(
          DUCKKIT_ERROR_CODE.QUERY_TIMEOUT,
          'Too slow',
        ),
      );
    await fixture.whenStable();
    page
      .querySelector<HTMLButtonElement>('[role=alert] button')
      ?.click();
    expect(TestBed.inject(DuckDB).status()).toBe('error');
    fixture.detectChanges();
    duckdb.expectOne('sum(').flush([{ total: 42 }]);
    await fixture.whenStable();
    expect(page.textContent).toContain('Total: 42');
  });
});
