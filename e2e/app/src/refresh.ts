import { ApplicationConfig, Component, inject, signal } from '@angular/core';
import {
  DuckDB,
  fromHttp,
  isDuckkitError,
  opfs,
  provideDuckDB,
  selfHostedBundles,
  sqlResource,
} from 'ngx-duckkit';

interface Duck {
  name: string;
  price: number;
}

const starts = signal(0);

/** Two tables to refresh: `prices`, which DuckDB downloads, and `stock`, which HttpClient does. */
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

  async refresh(name: string): Promise<void> {
    this.refreshing.set(true);
    this.failure.set(undefined);
    try {
      await this.duckdb.refresh(name);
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
const file = new URLSearchParams(location.search).get('file');

export const refreshConfig: ApplicationConfig = {
  providers: [
    provideDuckDB({
      bundles: selfHostedBundles(),
      ...(file ? { storage: opfs(file) } : {}),
      tables: {
        prices: 'data/prices.csv',
        stock: fromHttp('data/stock.csv'),
      },
      init: () => starts.update((n) => n + 1),
    }),
  ],
};
