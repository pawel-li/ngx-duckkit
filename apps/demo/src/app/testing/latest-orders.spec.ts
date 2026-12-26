import { TestBed } from '@angular/core/testing';
import {
  DuckDBTestingController,
  provideDuckDBStub,
} from 'ngx-duckkit/testing';
import { LatestOrders } from './latest-orders';

describe('LatestOrders', () => {
  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideDuckDBStub()],
    });
  });

  afterEach(() => {
    // Fails for a query that the test did not expect.
    TestBed.inject(DuckDBTestingController).verify();
  });

  function setup() {
    const duckdb = TestBed.inject(DuckDBTestingController);
    const fixture = TestBed.createComponent(LatestOrders);
    const page: HTMLElement = fixture.nativeElement;
    // Has the component run its query.
    TestBed.tick();
    return { duckdb, fixture, page };
  }

  it('shows the orders of the region', async () => {
    const { duckdb, fixture, page } = setup();
    expect(page.textContent).toContain('Loading…');

    const request = duckdb.expectOne('FROM orders');
    expect(request.query.params).toEqual(['EMEA']);
    request.flush([{ id: 1, product: 'Duck call', amount: 40 }]);
    await fixture.whenStable();
    expect(page.textContent).toContain('Duck call: 40');
  });

  it('can try again after an error', async () => {
    const { duckdb, fixture, page } = setup();
    duckdb.expectOne('FROM orders').error('IO Error: No network');
    await fixture.whenStable();
    expect(page.textContent).toContain('IO Error: No network');

    page.querySelector('button')?.click();
    TestBed.tick();
    duckdb.expectOne('FROM orders').flush([]);
    await fixture.whenStable();
    expect(page.textContent).toContain('No orders');
  });
});
