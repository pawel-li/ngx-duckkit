import { CurrencyPipe, DatePipe } from '@angular/common';
import { Component, inject, signal } from '@angular/core';
import {
  QueryClient,
  injectQuery,
  keepPreviousData,
} from '@tanstack/angular-query';
import { DuckDB, sql } from 'ngx-duckkit';

interface Order {
  id: number;
  product: string;
  amount: number;
}

@Component({
  selector: 'app-tanstack-query',
  imports: [CurrencyPipe, DatePipe],
  template: `
    <div>
      @for (name of ['EMEA', 'Americas', 'APAC']; track name) {
        <button
          type="button"
          [attr.aria-pressed]="region() === name"
          (click)="region.set(name)"
        >
          {{ name }}
        </button>
      }
      <button type="button" (click)="refresh()">
        Run it again
      </button>
    </div>

    <p>
      Rows from
      <b>{{ orders.dataUpdatedAt() | date: 'mediumTime' }}</b>
    </p>
    <ul>
      @for (order of orders.data(); track order.id) {
        <li>
          {{ order.product }} <b>{{ order.amount | currency }}</b>
        </li>
      }
    </ul>
  `,
})
export class TanStackQuery {
  // #region docs
  readonly #duckdb = inject(DuckDB);
  readonly #queryClient = inject(QueryClient);
  readonly region = signal('EMEA');

  readonly orders = injectQuery(() => ({
    queryKey: ['orders', this.region()] as const,
    queryFn: ({ queryKey: [, region], signal }) =>
      this.#duckdb.query<Order>(
        sql`
          SELECT * FROM orders
          WHERE region = ${region}
          ORDER BY amount DESC, id
          LIMIT 5`,
        { signal },
      ),
    // DuckDB runs in the page: it needs no network.
    networkMode: 'always',
    // Wrong SQL is still wrong the second time.
    retry: false,
    // The table changes only when you change it.
    staleTime: Infinity,
    // Shows the old rows until the new ones are here.
    placeholderData: keepPreviousData,
  }));

  /** Runs the queries again whose key starts with 'orders'. */
  refresh() {
    void this.#queryClient.invalidateQueries({
      queryKey: ['orders'],
    });
  }
  // #endregion docs
}
