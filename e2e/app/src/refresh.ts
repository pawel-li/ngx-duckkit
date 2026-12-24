import { ApplicationConfig, Component, inject, signal } from '@angular/core';
import {
  DuckDB,
  fromHttp,
  incremental,
  isDuckkitError,
  opfs,
  provideDuckDB,
  selfHostedBundles,
  sql,
  sqlResource,
} from 'ngx-duckkit';

interface Duck {
  name: string;
  price: number;
}

const starts = signal(0);

/**
 * Tables to refresh: `prices`, which DuckDB downloads, `stock`, which HttpClient does, and `orders`,
 * which gets only the rows that changed.
 */
@Component({
  selector: 'app-root',
  template: `
    <input
      type="number"
      aria-label="Minimum price"
      [value]="min()"
      #price
      (input)="min.set(price.valueAsNumber)"
    />
    <button type="button" (click)="refresh('prices')">Refresh prices</button>
    <button type="button" (click)="refresh('stock')">Refresh stock</button>
    <button type="button" (click)="refresh('orders')">Refresh orders</button>
    <button type="button" (click)="refresh('orders', { full: true })">
      Load all orders
    </button>
    <button type="button" (click)="halve()">Halve the prices of orders</button>

    <p data-testid="status">{{ duckdb.status() }}</p>
    <p data-testid="starts">{{ starts() }}</p>
    <p data-testid="refreshing">{{ refreshing() }}</p>
    <p data-testid="code">{{ code() }}</p>
    <p data-testid="error">{{ message() }}</p>
    <ul aria-label="prices">
      @for (duck of prices.hasValue() ? prices.value() : []; track $index) {
        <li>{{ duck.name }} {{ duck.price }}</li>
      }
    </ul>
    <ul aria-label="stock">
      @for (duck of stock.hasValue() ? stock.value() : []; track $index) {
        <li>{{ duck.name }} {{ duck.price }}</li>
      }
    </ul>
    <ul aria-label="orders">
      @for (duck of orders.hasValue() ? orders.value() : []; track $index) {
        <li>{{ duck.name }} {{ duck.price }}</li>
      }
    </ul>
  `,
})
export class Refresh {
  readonly duckdb = inject(DuckDB);
  readonly starts = starts;
  readonly min = signal(0);
  readonly refreshing = signal(false);
  readonly failure = signal<unknown>(undefined);
  readonly prices = this.rowsOf('prices');
  readonly stock = this.rowsOf('stock');
  readonly orders = this.rowsOf('orders');

  /** A write of the app, which names the table for what shows it to follow. */
  halve(): Promise<unknown> {
    return this.duckdb.query(sql`UPDATE orders SET price = price / 2`, {
      changes: ['orders'],
    });
  }

  async refresh(name: string, options?: { full: boolean }): Promise<void> {
    this.refreshing.set(true);
    this.failure.set(undefined);
    try {
      await this.duckdb.refresh(name, options);
    } catch (error) {
      this.failure.set(error);
    } finally {
      this.refreshing.set(false);
    }
  }

  /** The code of the error on show: that of the last refresh, or the database's. */
  code(): string {
    const error = this.failure() ?? this.duckdb.error();
    return isDuckkitError(error) ? error.code : '';
  }

  /** The same error in words, for the report of a test that fails. */
  message(): string {
    const error = this.failure() ?? this.duckdb.error();
    return error instanceof Error ? `${error.message} (${error.cause})` : '';
  }

  private rowsOf(name: string) {
    return sqlResource<Duck>(
      ({ sql, table }) =>
        sql`SELECT name, price FROM ${table(name)} WHERE price >= ${this.min()} ORDER BY price`,
    );
  }
}

// In OPFS only when the address names a file, as that needs DuckDB 2.
const params = new URLSearchParams(location.search);
const file = params.get('file');
const maxAge = params.get('maxAge');

export const refreshConfig: ApplicationConfig = {
  providers: [
    provideDuckDB({
      bundles: selfHostedBundles(),
      ...(file
        ? { storage: opfs(file, { shared: params.has('shared') }) }
        : {}),
      tables: {
        prices: 'data/prices.csv',
        stock: fromHttp('data/stock.csv'),
        orders: {
          source: 'data/orders.csv',
          ...(maxAge === null ? {} : { maxAge: Number(maxAge) }),
          incremental: incremental({
            key: 'id',
            version: 'version',
            deleted: 'gone',
            changes: (since) => fromHttp(`data/orders.csv?since=${since}`),
          }),
        },
      },
      init: () => starts.update((n) => n + 1),
    }),
  ],
};
