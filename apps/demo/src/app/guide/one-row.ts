import { CurrencyPipe, DecimalPipe } from '@angular/common';
import { Component, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { sqlResource } from 'ngx-duckkit';

interface Order {
  id: number;
  product: string;
  amount: number;
}

@Component({
  selector: 'app-one-row',
  imports: [CurrencyPipe, DecimalPipe, FormsModule],
  template: `
    <label>
      Region
      <select [(ngModel)]="region">
        <option>EMEA</option>
        <option>Americas</option>
        <option>APAC</option>
        <option>Mars</option>
      </select>
    </label>

    <p>
      <b>{{ count.value() | number }}</b> orders
    </p>
    @if (largest.value(); as order) {
      <p>
        The largest: {{ order.product }},
        <b>{{ order.amount | currency }}</b>
      </p>
    }
  `,
})
export class OneRow {
  // #region docs
  readonly region = signal('EMEA');

  // One row: an Order, or undefined when there is none.
  readonly largest = sqlResource.first<Order>(
    ({ sql }) => sql`
      SELECT id, product, amount
      FROM orders
      WHERE region = ${this.region()}
      ORDER BY amount DESC, id
      LIMIT 1`,
    { keepPrevious: true },
  );

  // One value: a number.
  readonly count = sqlResource.scalar<number>(
    ({ sql }) => sql`
      SELECT count(*)
      FROM orders
      WHERE region = ${this.region()}`,
    { defaultValue: 0, keepPrevious: true },
  );
  // #endregion docs
}
