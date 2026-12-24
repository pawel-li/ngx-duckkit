import { CurrencyPipe } from '@angular/common';
import { httpResource } from '@angular/common/http';
import { Component, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { sqlResource } from 'ngx-duckkit';

interface User {
  name: string;
  region: string;
}

interface Order {
  id: number;
  product: string;
  amount: number;
}

@Component({
  selector: 'app-chain',
  imports: [CurrencyPipe, FormsModule],
  template: `
    <label>
      User
      <select [(ngModel)]="id">
        @for (id of [1, 2, 3]; track id) {
          <option [ngValue]="id">{{ id }}</option>
        }
      </select>
    </label>

    @if (user.hasValue()) {
      <p>
        {{ user.value().name }} works in {{ user.value().region }}
      </p>
    }
    <ul>
      @for (order of orders.value(); track order.id) {
        <li>
          {{ order.product }} <b>{{ order.amount | currency }}</b>
        </li>
      }
    </ul>
  `,
})
export class Chain {
  // #region docs
  readonly id = signal(1);

  // From a server.
  readonly user = httpResource<User>(
    () => `/ngx-duckkit/data/users/${this.id()}.json`,
  );

  // From DuckDB, once the user is there.
  readonly orders = sqlResource<Order>(
    ({ sql, chain }) => sql`
      SELECT * FROM orders
      WHERE region = ${chain(this.user)?.region}
      ORDER BY id
      LIMIT 5`,
    { keepPrevious: true },
  );
  // #endregion docs
}
