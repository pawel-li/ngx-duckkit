import { CurrencyPipe, DecimalPipe } from '@angular/common';
import { Component, computed } from '@angular/core';
import { sqlResource } from 'ngx-duckkit';
import { z } from 'zod';

// #region docs
const OrderRow = z.object({
  id: z.number(),
  amount: z.number(),
});

// #endregion docs

@Component({
  selector: 'app-validate-first',
  imports: [CurrencyPipe, DecimalPipe],
  template: `
    @if (orders.error(); as error) {
      <pre role="alert">{{ error.message }}</pre>
    } @else {
      <p>
        <b>{{ orders.value().length | number }}</b> orders, on
        average
        <b>{{ average() | currency }}</b>
      </p>
    }
  `,
})
export class ValidateFirst {
  // #region docs
  readonly orders = sqlResource(
    ({ sql }) => sql`SELECT id, amount FROM orders`,
    OrderRow,
    { validate: 'first', defaultValue: [] },
  );
  // #endregion docs

  readonly average = computed(() => {
    const orders = this.orders.value();
    const sum = orders.reduce(
      (total, { amount }) => total + amount,
      0,
    );
    return sum / (orders.length || 1);
  });
}
