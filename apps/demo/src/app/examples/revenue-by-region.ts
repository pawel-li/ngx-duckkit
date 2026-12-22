import { CurrencyPipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, signal } from '@angular/core';
import { SqlTag, sqlResource } from 'ngx-duckkit';

interface Revenue {
  region: string;
  orders: number;
  revenue: number;
}

@Component({
  selector: 'app-revenue-by-region',
  imports: [CurrencyPipe],
  template: `
    <label>
      Amount at least {{ minAmount() }}
      <input
        type="range"
        max="500"
        step="50"
        [value]="minAmount()"
        #amount
        (input)="minAmount.set(amount.valueAsNumber)"
      />
    </label>

    <p>{{ total.value()[0]?.orders }} orders match</p>
    <ul>
      @for (row of revenue.value(); track row.region) {
        <li>{{ row.region }}: {{ row.revenue | currency }}</li>
      }
    </ul>
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class RevenueByRegion {
  protected readonly minAmount = signal(100);

  // One WHERE clause for both queries. The signal it reads makes both of them reactive.
  readonly #where = (sql: SqlTag) => sql`WHERE amount >= ${this.minAmount()}`;

  protected readonly revenue = sqlResource<Revenue>(
    ({ sql }) => sql`
      SELECT region, count(*) AS orders, sum(amount) AS revenue
      FROM orders ${this.#where(sql)}
      GROUP BY region
      ORDER BY revenue DESC`,
    { defaultValue: [] },
  );

  protected readonly total = sqlResource<{ orders: number }>(
    ({ sql }) => sql`SELECT count(*) AS orders FROM orders ${this.#where(sql)}`,
    { defaultValue: [] },
  );
}
