import { CurrencyPipe, DatePipe } from '@angular/common';
import { Component, computed, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { SqlRowValidationError, sqlResource } from 'ngx-duckkit';
import { z } from 'zod';

// #region docs
const OrderRow = z.object({
  id: z.number(),
  region: z.enum(['EMEA', 'Americas', 'APAC']),
  amount: z.number(),
  // A DATE arrives as a number, which this makes a Date.
  ordered_on: z.coerce.date(),
});

// #endregion docs

@Component({
  selector: 'app-validate-rows',
  imports: [CurrencyPipe, DatePipe, FormsModule],
  template: `
    <label>
      <input type="checkbox" [(ngModel)]="broken" />
      Give the second row a region that does not exist
    </label>

    @if (orders.hasValue()) {
      <ul>
        @for (order of orders.value(); track order.id) {
          <li>
            {{ order.region }},
            {{ order.ordered_on | date: 'mediumDate' : 'UTC' }}
            <b>{{ order.amount | currency }}</b>
          </li>
        }
      </ul>
    } @else if (problem(); as text) {
      <pre role="alert">{{ text }}</pre>
    }
  `,
})
export class ValidateRows {
  readonly broken = signal(false);

  // #region docs
  // Each row has the type of the schema: z.infer<typeof OrderRow>
  readonly orders = sqlResource(
    ({ sql }) => sql`
      SELECT id, amount, ordered_on,
        if(id = 2 AND ${this.broken()}, 'Mars', region) AS region
      FROM orders
      ORDER BY id
      LIMIT 3`,
    OrderRow,
  );

  readonly problem = computed(() => {
    const error = this.orders.error();
    return error instanceof SqlRowValidationError
      ? `Row ${error.index}\n${z.prettifyError(error)}`
      : error?.message;
  });
  // #endregion docs
}
