import { CurrencyPipe, DecimalPipe } from '@angular/common';
import {
  Component,
  computed,
  linkedSignal,
  signal,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { sqlResource } from 'ngx-duckkit';

interface Order {
  id: number;
  product: string;
  amount: number;
}

@Component({
  selector: 'app-pages',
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

    <ul [style.opacity]="orders.isLoading() ? 0.5 : 1">
      @for (order of orders.value(); track order.id) {
        <li>
          {{ order.product }} <b>{{ order.amount | currency }}</b>
        </li>
      }
    </ul>

    <div>
      <button
        type="button"
        [disabled]="page() === 0"
        (click)="page.set(page() - 1)"
      >
        Previous
      </button>
      Page {{ page() + 1 | number }} of {{ pages() | number }}
      <button
        type="button"
        [disabled]="page() + 1 >= pages()"
        (click)="page.set(page() + 1)"
      >
        Next
      </button>
    </div>
  `,
})
export class Pages {
  // #region docs
  readonly pageSize = 5;
  readonly region = signal('EMEA');

  // Goes back to the first page when the region changes.
  readonly page = linkedSignal({
    source: this.region,
    computation: () => 0,
  });

  readonly orders = sqlResource<Order>(
    ({ sql }) => sql`
      SELECT id, product, amount
      FROM orders
      WHERE region = ${this.region()}
      ORDER BY amount DESC, id
      LIMIT ${this.pageSize} OFFSET ${this.page() * this.pageSize}`,
    { defaultValue: [], keepPrevious: true },
  );

  // Does not read the page, so it runs only for a new region.
  readonly count = sqlResource.scalar<number>(
    ({ sql }) => sql`
      SELECT count(*)
      FROM orders
      WHERE region = ${this.region()}`,
    { defaultValue: 0, keepPrevious: true },
  );

  readonly pages = computed(() =>
    Math.max(1, Math.ceil(this.count.value() / this.pageSize)),
  );
  // #endregion docs
}
