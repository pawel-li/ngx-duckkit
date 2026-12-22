import { CurrencyPipe, DatePipe } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  debounced,
  linkedSignal,
  signal,
} from '@angular/core';
import { sqlResource } from 'ngx-duckkit';

interface Order {
  id: number;
  ordered_on: number;
  product: string;
  amount: number;
}

const PAGE_SIZE = 5;

@Component({
  selector: 'app-order-search',
  imports: [CurrencyPipe, DatePipe],
  template: `
    <input
      type="search"
      placeholder="Search products"
      aria-label="Search products"
      #box
      (input)="search.set(box.value)"
    />

    <ol [start]="page() * pageSize + 1">
      @for (order of rows(); track order.id) {
        <li>
          {{ order.product }}, {{ order.amount | currency }},
          {{ order.ordered_on | date: 'mediumDate' : 'UTC' }}
        </li>
      } @empty {
        <li>No orders</li>
      }
    </ol>

    <button type="button" [disabled]="page() === 0" (click)="turn(-1)">
      Previous
    </button>
    <button
      type="button"
      [disabled]="rows().length < pageSize"
      (click)="turn(1)"
    >
      Next
    </button>
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class OrderSearch {
  protected readonly pageSize = PAGE_SIZE;
  protected readonly search = signal('');

  // Waits for a pause in typing, so there is one query per search and not one per key.
  readonly #settled = debounced(this.search, 250);

  // Back to the first page whenever the search changes.
  protected readonly page = linkedSignal({
    source: () => this.#settled.value(),
    computation: () => 0,
  });

  readonly #orders = sqlResource<Order>(
    ({ sql }) => sql`
      SELECT id, ordered_on, product, amount
      FROM orders
      WHERE product ILIKE ${`%${this.#settled.value()}%`}
      ORDER BY ordered_on DESC, id
      LIMIT ${PAGE_SIZE} OFFSET ${this.page() * PAGE_SIZE}`,
  );

  // Keeps the last rows on screen while the next ones load.
  protected readonly rows = linkedSignal<Order[] | undefined, Order[]>({
    source: () => (this.#orders.hasValue() ? this.#orders.value() : undefined),
    computation: (rows, previous) => rows ?? previous?.value ?? [],
  });

  protected turn(by: number): void {
    this.page.update((page) => page + by);
  }
}
