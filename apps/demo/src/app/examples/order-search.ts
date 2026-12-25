import { CurrencyPipe, DatePipe } from '@angular/common';
import {
  Component,
  debounced,
  linkedSignal,
  signal,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { sqlResource } from 'ngx-duckkit';

interface Order {
  id: number;
  ordered_on: number;
  product: string;
  amount: number;
}

@Component({
  selector: 'app-order-search',
  imports: [CurrencyPipe, DatePipe, FormsModule],
  template: `
    <input
      type="search"
      placeholder="Search products, for example boots"
      aria-label="Search products"
      [(ngModel)]="search"
    />

    @if (orders.hasValue()) {
      <ul>
        @for (order of orders.value(); track order.id) {
          <li>
            {{ order.product }},
            {{ order.ordered_on | date: 'mediumDate' : 'UTC' }}
            <b>{{ order.amount | currency }}</b>
          </li>
        } @empty {
          <li>No orders</li>
        }
      </ul>

      <div>
        <button
          type="button"
          [disabled]="page() === 0"
          (click)="turn(-1)"
        >
          Previous
        </button>
        Page {{ page() + 1 }}
        <button
          type="button"
          [disabled]="orders.value().length < pageSize"
          (click)="turn(1)"
        >
          Next
        </button>
      </div>
    } @else if (orders.error(); as error) {
      <p role="alert">{{ error.message }}</p>
    }
  `,
})
export class OrderSearch {
  // #region docs
  readonly pageSize = 5;
  readonly search = signal('');

  // Waits until you stop typing, so not every key sends a query.
  readonly #settled = debounced(this.search, 250);

  // Goes back to the first page when the search changes.
  readonly page = linkedSignal({
    source: () => this.#settled.value(),
    computation: () => 0,
  });

  readonly orders = sqlResource<Order>(
    ({ sql }) => sql`
      SELECT id, ordered_on, product, amount
      FROM orders
      WHERE product ILIKE '%' || ${this.#settled.value()} || '%'
      ORDER BY ordered_on DESC, id
      LIMIT ${this.pageSize} OFFSET ${this.page() * this.pageSize}`,
    { defaultValue: [], keepPrevious: true },
  );

  turn(by: number) {
    this.page.update((page) => page + by);
  }
  // #endregion docs
}
