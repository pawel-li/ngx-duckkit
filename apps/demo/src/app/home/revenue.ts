import { CurrencyPipe } from '@angular/common';
import { Component, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { sqlResource } from 'ngx-duckkit';

interface Revenue {
  region: string;
  revenue: number;
}

@Component({
  selector: 'app-revenue',
  imports: [CurrencyPipe, FormsModule],
  template: `
    <label>
      Amount at least {{ minAmount() }}
      <input type="range" max="490" [(ngModel)]="minAmount" />
    </label>

    @if (revenue.hasValue()) {
      <ul>
        @for (row of revenue.value(); track row.region) {
          <li>
            {{ row.region }}
            <meter
              aria-hidden="true"
              max="1e7"
              [value]="row.revenue"
            ></meter>
            <b>{{ row.revenue | currency }}</b>
          </li>
        }
      </ul>
    } @else if (revenue.error(); as error) {
      <p role="alert">{{ error.message }}</p>
    }
    <p>
      Each step reads 100,000 orders again, here in your browser.
    </p>
  `,
})
export class RevenueOnHome {
  // #region docs
  readonly minAmount = signal(100);

  readonly revenue = sqlResource<Revenue>(
    ({ sql }) => sql`
      SELECT region, sum(amount) AS revenue
      FROM orders
      WHERE amount >= ${this.minAmount()}
      GROUP BY region
      ORDER BY region`,
    { keepPrevious: true },
  );
  // #endregion docs
}
