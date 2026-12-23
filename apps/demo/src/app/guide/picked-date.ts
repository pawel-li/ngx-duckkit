import { CurrencyPipe } from '@angular/common';
import { Component, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { sqlResource } from 'ngx-duckkit';

interface Order {
  id: number;
  product: string;
  amount: number;
}

@Component({
  selector: 'app-picked-date',
  imports: [CurrencyPipe, FormsModule],
  template: `
    <label>
      Ordered on
      <input
        type="date"
        min="2026-01-01"
        max="2026-12-31"
        [(ngModel)]="day"
      />
    </label>

    <ul>
      @for (order of orders.value(); track order.id) {
        <li>
          {{ order.product }} <b>{{ order.amount | currency }}</b>
        </li>
      } @empty {
        <li>No orders on this day</li>
      }
    </ul>
  `,
})
export class PickedDate {
  // #region docs
  // The field gives text, which is what DuckDB needs.
  readonly day = signal('2026-03-01');

  readonly orders = sqlResource<Order>(
    ({ sql }) => sql`
      SELECT * FROM orders
      WHERE ordered_on = ${this.day() || null}
      ORDER BY id
      LIMIT 5`,
    { keepPrevious: true },
  );
  // #endregion docs
}
