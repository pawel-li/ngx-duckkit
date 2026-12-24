import { DatePipe } from '@angular/common';
import {
  ApplicationConfig,
  Component,
  inject,
} from '@angular/core';
import {
  QueryClient,
  injectMutation,
  injectQuery,
  provideTanStackQuery,
} from '@tanstack/angular-query';
import { DuckDB, provideDuckDB, sql } from 'ngx-duckkit';

export const appConfig: ApplicationConfig = {
  providers: [
    provideDuckDB({
      tables: { orders: '/ngx-duckkit/data/orders.csv' },
    }),
    provideTanStackQuery(() => new QueryClient()),
  ],
};

interface Order {
  id: number;
  product: string;
}

@Component({
  selector: 'app-tanstack-refresh',
  imports: [DatePipe],
  template: `
    <div>
      <button
        type="button"
        [disabled]="refreshOrders.isPending()"
        (click)="refreshOrders.mutate()"
      >
        Load again
      </button>
      @if (orders.data(); as rows) {
        <p>
          {{ rows.length }} orders, read at
          <b>{{ orders.dataUpdatedAt() | date: 'mediumTime' }}</b>
        </p>
      }
    </div>
  `,
})
export class TanStackRefresh {
  readonly #duckdb = inject(DuckDB);
  readonly #queryClient = inject(QueryClient);

  readonly orders = injectQuery(() => ({
    queryKey: ['orders'],
    queryFn: ({ signal }) =>
      this.#duckdb.query<Order>(sql`FROM orders`, { signal }),
    networkMode: 'always',
    staleTime: Infinity,
  }));

  // #region docs
  readonly refreshOrders = injectMutation(() => ({
    mutationFn: () => this.#duckdb.refresh('orders'),
    // Runs the queries again whose key starts with 'orders'.
    onSuccess: () =>
      this.#queryClient.invalidateQueries({ queryKey: ['orders'] }),
  }));
  // #endregion docs
}
