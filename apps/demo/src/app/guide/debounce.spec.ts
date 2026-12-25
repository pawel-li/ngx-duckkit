import { TestBed } from '@angular/core/testing';
import {
  DuckDBTestingController,
  provideDuckDBStub,
} from 'ngx-duckkit/testing';
import { Debounce } from './debounce';

describe('Debounce', () => {
  it('sends one query for a word that is typed', async () => {
    TestBed.configureTestingModule({
      providers: [provideDuckDBStub()],
    });
    const fixture = TestBed.createComponent(Debounce);
    const duckdb = TestBed.inject(DuckDBTestingController);
    fixture.detectChanges();
    const order = { id: 1, product: 'Rubber duck', amount: 5 };
    duckdb.expectOne('FROM orders').flush([order]);
    await fixture.whenStable();

    for (const text of ['b', 'bo', 'boots']) {
      fixture.componentInstance.search.set(text);
      fixture.detectChanges();
      duckdb.expectNone('FROM orders');
    }
    const request = await vi.waitFor(() => {
      fixture.detectChanges();
      return duckdb.expectOne('FROM orders');
    });
    expect(request.query.params).toEqual(['%boots%']);
    // The old rows stay meanwhile.
    expect(fixture.nativeElement.textContent).toContain(
      'Rubber duck',
    );
    request.flush([{ ...order, product: 'Duck boots' }]);
    await fixture.whenStable();
    expect(fixture.nativeElement.textContent).toContain(
      'Duck boots',
    );
    duckdb.verify();
  });
});
