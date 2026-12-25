import { CurrencyPipe } from '@angular/common';
import { Component, debounced, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { sqlResource } from 'ngx-duckkit';

interface Order {
  id: number;
  product: string;
  amount: number;
}

@Component({
  selector: 'app-debounce',
  imports: [CurrencyPipe, FormsModule],
  template: `
    <label>
      Product
      <input type="search" [(ngModel)]="search" />
    </label>

    <ul>
      @for (order of orders.value(); track order.id) {
        <li>
          {{ order.product }}
          <b>{{ order.amount | currency }}</b>
        </li>
      }
    </ul>
  `,
})
export class Debounce {
  // #region docs
  readonly search = signal('duck');
  readonly settled = debounced(this.search, 250);

  readonly orders = sqlResource<Order>(
    ({ sql }) => sql`
      SELECT * FROM orders
      WHERE product ILIKE ${`%${this.settled.value()}%`}
      ORDER BY id
      LIMIT 5`,
    { keepPrevious: true },
  );
  // #endregion docs
}
