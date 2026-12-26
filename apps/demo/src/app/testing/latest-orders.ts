import { Component, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { sqlResource } from 'ngx-duckkit';

interface Order {
  id: number;
  product: string;
  amount: number;
}

@Component({
  selector: 'app-latest-orders',
  imports: [FormsModule],
  template: `
    <label>
      Region
      <select [(ngModel)]="region">
        <option>EMEA</option>
        <option>Americas</option>
        <option>APAC</option>
      </select>
    </label>

    @if (orders.isLoading()) {
      <p>Loading…</p>
    } @else if (orders.error(); as error) {
      <p role="alert">{{ error.message }}</p>
      <button type="button" (click)="orders.reload()">
        Try again
      </button>
    } @else {
      <ul>
        @for (order of orders.value(); track order.id) {
          <li>{{ order.product }}: {{ order.amount }}</li>
        } @empty {
          <li>No orders</li>
        }
      </ul>
    }
  `,
})
export class LatestOrders {
  readonly region = signal('EMEA');

  readonly orders = sqlResource<Order>(
    ({ sql }) => sql`
      SELECT id, product, amount
      FROM orders
      WHERE region = ${this.region()}
      ORDER BY ordered_on DESC, id
      LIMIT 5`,
  );
}
