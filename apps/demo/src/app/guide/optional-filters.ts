import { CurrencyPipe } from '@angular/common';
import { Component, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { sqlResource } from 'ngx-duckkit';

interface Order {
  id: number;
  region: string;
  product: string;
  amount: number;
}

@Component({
  selector: 'app-optional-filters',
  imports: [CurrencyPipe, FormsModule],
  template: `
    <div>
      <label>
        Region
        <select [(ngModel)]="region">
          <option value="">All</option>
          <option>EMEA</option>
          <option>Americas</option>
          <option>APAC</option>
        </select>
      </label>
      <label>
        Amount at least {{ minAmount() }}
        <input type="range" max="490" [(ngModel)]="minAmount" />
      </label>
    </div>

    <ul>
      @for (order of orders.value(); track order.id) {
        <li>
          {{ order.region }}: {{ order.product }}
          <b>{{ order.amount | currency }}</b>
        </li>
      }
    </ul>
  `,
})
export class OptionalFilters {
  // #region docs
  readonly region = signal('');
  readonly minAmount = signal(100);

  readonly orders = sqlResource<Order>(
    ({ sql }) => sql`
      SELECT * FROM orders
      WHERE amount >= ${this.minAmount()}
      ${this.region() ? sql`AND region = ${this.region()}` : sql``}
      ORDER BY id
      LIMIT 5`,
    { keepPrevious: true },
  );
  // #endregion docs
}
