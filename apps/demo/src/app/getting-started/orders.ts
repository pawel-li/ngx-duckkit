import { Component, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { sqlResource } from 'ngx-duckkit';

interface Order {
  id: number;
  product: string;
  amount: number;
}

@Component({
  selector: 'app-orders',
  imports: [FormsModule],
  template: `
    <label>
      Amount at least {{ minAmount() }}
      <input
        type="range"
        max="1000"
        step="10"
        [(ngModel)]="minAmount"
      />
    </label>

    @if (orders.hasValue()) {
      <ul>
        @for (order of orders.value(); track order.id) {
          <li>
            {{ order.product }} <b>{{ order.amount }}</b>
          </li>
        }
      </ul>
    } @else if (orders.error(); as error) {
      <p role="alert">{{ error.message }}</p>
    } @else {
      <p>Loading…</p>
    }
  `,
})
export class Orders {
  readonly minAmount = signal(500);

  readonly orders = sqlResource<Order>(
    ({ sql }) => sql`
      SELECT * FROM orders
      WHERE amount >= ${this.minAmount()}
      ORDER BY amount
      LIMIT 5`,
    // Shows the old rows until the new ones are here.
    { keepPrevious: true },
  );
}
