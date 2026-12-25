import { Type } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideDuckDBTesting } from 'ngx-duckkit/testing';
import { Orders } from '../getting-started/orders';
import { ByRegion } from '../guide/by-region';
import { RevenueOnHome } from '../home/revenue';
import { Notes } from './notes';
import { OrderSearch } from './order-search';
import { RevenueByRegion } from './revenue-by-region';

// People copy these whole, so they must not break when a query fails.
it.each<[string, Type<unknown>]>([
  ['getting-started/orders', Orders],
  ['home/revenue', RevenueOnHome],
  ['guide/by-region', ByRegion],
  ['examples/notes', Notes],
  ['examples/order-search', OrderSearch],
  ['examples/revenue-by-region', RevenueByRegion],
])('%s shows why its query failed', async (_, component) => {
  TestBed.configureTestingModule({
    // Without the table that the queries read.
    providers: [provideDuckDBTesting()],
  });
  const fixture = TestBed.createComponent(component);
  await fixture.whenStable();
  const page: HTMLElement = fixture.nativeElement;
  expect(page.querySelector('[role=alert]')?.textContent).toMatch(
    /Table with name \w+ does not exist/,
  );
});
