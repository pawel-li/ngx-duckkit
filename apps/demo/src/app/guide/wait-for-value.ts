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
  selector: 'app-wait-for-value',
  imports: [CurrencyPipe, FormsModule],
  template: `
    <label>
      Order number
      <input
        type="number"
        min="1"
        placeholder="Try 42"
        [(ngModel)]="id"
      />
    </label>

    <p>
      The resource is <b>{{ order.status() }}</b>
    </p>
    @if (order.value(); as order) {
      <p>{{ order.product }}, {{ order.amount | currency }}</p>
    }
  `,
})
export class WaitForValue {
  // #region docs
  readonly id = signal<number | null>(null);

  readonly order = sqlResource.first<Order>(({ sql }) => {
    const id = this.id();
    return id === null
      ? undefined
      : sql`SELECT * FROM orders WHERE id = ${id}`;
  });
  // #endregion docs
}
