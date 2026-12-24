import { CurrencyPipe, DecimalPipe } from '@angular/common';
import { Component, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { SqlTag, sqlResource } from 'ngx-duckkit';

interface Revenue {
  region: string;
  revenue: number;
}

@Component({
  selector: 'app-revenue-by-region',
  imports: [CurrencyPipe, DecimalPipe, FormsModule],
  template: `
    <label>
      Amount at least {{ minAmount() }}
      <input
        type="range"
        max="500"
        step="10"
        [(ngModel)]="minAmount"
      />
    </label>

    <p>
      <b>{{ total.value()[0]?.orders | number }}</b> orders match
    </p>
    <ul>
      @for (row of revenue.value(); track row.region) {
        <li>
          {{ row.region }} <b>{{ row.revenue | currency }}</b>
        </li>
      }
    </ul>
  `,
})
export class RevenueByRegion {
  // #region docs
  readonly minAmount = signal(100);

  // The signal it reads makes both queries run again.
  readonly #where = (sql: SqlTag) =>
    sql`WHERE amount >= ${this.minAmount()}`;

  readonly revenue = sqlResource<Revenue>(
    ({ sql }) => sql`
      SELECT region, sum(amount) AS revenue
      FROM orders ${this.#where(sql)}
      GROUP BY region
      ORDER BY revenue DESC`,
    { defaultValue: [], keepPrevious: true },
  );

  readonly total = sqlResource<{ orders: number }>(
    ({ sql }) => sql`
      SELECT count(*) AS orders
      FROM orders ${this.#where(sql)}`,
    { defaultValue: [], keepPrevious: true },
  );
  // #endregion docs
}
