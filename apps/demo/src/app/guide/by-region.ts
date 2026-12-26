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
  selector: 'app-by-region',
  imports: [CurrencyPipe, FormsModule],
  template: `
    <label>
      Region
      <select [(ngModel)]="region">
        <option>EMEA</option>
        <option>Americas</option>
        <option>APAC</option>
      </select>
    </label>

    @if (orders.hasValue()) {
      <ul>
        @for (order of orders.value(); track order.id) {
          <li>
            {{ order.product }} <b>{{ order.amount | currency }}</b>
          </li>
        }
      </ul>
    } @else if (orders.error(); as error) {
      <p role="alert">{{ error.message }}</p>
    }
  `,
})
export class ByRegion {
  // #region docs
  readonly region = signal('EMEA');

  readonly orders = sqlResource<Order>(
    ({ sql }) => sql`
      SELECT id, product, amount
      FROM orders
      WHERE region = ${this.region()}
      ORDER BY amount DESC, id
      LIMIT 5`,
    // Shows the old rows until the new ones are here.
    { keepPrevious: true },
  );
  // #endregion docs
}
