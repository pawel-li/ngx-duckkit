import { CurrencyPipe } from '@angular/common';
import { Component, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { sqlIdentifier, sqlResource } from 'ngx-duckkit';

interface Order {
  id: number;
  product: string;
  quantity: number;
  amount: number;
}

@Component({
  selector: 'app-sort-by',
  imports: [CurrencyPipe, FormsModule],
  template: `
    <label>
      Sort by
      <select [(ngModel)]="column">
        <option>product</option>
        <option>quantity</option>
        <option>amount</option>
      </select>
    </label>

    <table>
      <tr>
        <th>product</th>
        <th>quantity</th>
        <th>amount</th>
      </tr>
      @for (order of orders.value(); track order.id) {
        <tr>
          <td>{{ order.product }}</td>
          <td>{{ order.quantity }}</td>
          <td>{{ order.amount | currency }}</td>
        </tr>
      }
    </table>
  `,
})
export class SortBy {
  // #region docs
  readonly column = signal('amount');

  readonly orders = sqlResource<Order>(
    ({ sql }) => sql`
      SELECT * FROM orders
      ORDER BY ${sqlIdentifier(this.column())} DESC, id
      LIMIT 5`,
    { keepPrevious: true },
  );
  // #endregion docs
}
