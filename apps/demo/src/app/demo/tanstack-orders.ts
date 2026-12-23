import { CurrencyPipe, DatePipe } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  inject,
  signal,
} from '@angular/core';
import {
  QueryClient,
  injectQuery,
  keepPreviousData,
} from '@tanstack/angular-query';
import { DuckDB, sql } from 'ngx-duckkit';
import { Order, REGIONS, Region } from './seed';

/**
 * The same database through TanStack Query instead of `sqlResource()`: `injectQuery()` runs the
 * SQL with ngx-duckkit's `DuckDB` service and caches each region's rows under its own key, so
 * going back to a region shows its rows at once, without running the SQL again.
 */
@Component({
  selector: 'app-tanstack-orders',
  imports: [CurrencyPipe, DatePipe],
  templateUrl: './tanstack-orders.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class TanStackOrders {
  readonly #duckdb = inject(DuckDB);
  readonly #queryClient = inject(QueryClient);

  protected readonly regions = REGIONS;
  protected readonly region = signal<Region>('EMEA');

  protected readonly orders = injectQuery(() => ({
    queryKey: ['orders', 'largest', this.region()] as const,
    // The region comes from the key, which is the one this fetch belongs to.
    queryFn: ({ queryKey: [, , region], signal }) =>
      this.#duckdb.query<Order>(
        sql`SELECT * FROM orders WHERE region = ${region}
            ORDER BY amount DESC, id LIMIT 8`,
        { signal },
      ),
    // DuckDB runs in the page: it needs no network, and wrong SQL stays wrong on a retry.
    networkMode: 'always',
    retry: false,
    // The table only changes when we say so: cached rows never go stale on their own.
    staleTime: Infinity,
    // Keep showing the last region's rows while a new region loads.
    placeholderData: keepPreviousData,
  }));

  /** Marks every `orders` query stale, so TanStack Query runs the SQL again. */
  protected refresh(): void {
    void this.#queryClient.invalidateQueries({ queryKey: ['orders'] });
  }
}
