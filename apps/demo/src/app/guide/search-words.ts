import { CurrencyPipe } from '@angular/common';
import { Component, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { sqlJoin, sqlResource } from 'ngx-duckkit';

interface Order {
  id: number;
  product: string;
  amount: number;
}

@Component({
  selector: 'app-search-words',
  imports: [CurrencyPipe, FormsModule],
  template: `
    <label>
      Words in the product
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
export class SearchWords {
  // #region docs
  readonly search = signal('duck b');

  readonly orders = sqlResource<Order>(
    ({ sql }) => {
      const words = this.search().split(' ');
      const filters = words.map(
        (word) => sql`product ILIKE ${`%${word}%`}`,
      );
      return sql`
        SELECT * FROM orders
        WHERE ${sqlJoin(filters, sql` AND `)}
        ORDER BY id
        LIMIT 5`;
    },
    { keepPrevious: true },
  );
  // #endregion docs
}
