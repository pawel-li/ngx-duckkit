import { CurrencyPipe } from '@angular/common';
import { Component, inject, signal } from '@angular/core';
import { DuckDB, sql } from 'ngx-duckkit';
import { z } from 'zod';
// In your app, ResolveFn is from '@angular/router'.
import { ResolveFn, injectOrderRoute } from './router';

// #region docs
const OrderRow = z.object({
  id: z.number(),
  product: z.string(),
  amount: z.number(),
});
type Order = z.infer<typeof OrderRow>;

// In your routes:
// { path: 'orders/:id', …, resolve: { order: loadOrder } }
export const loadOrder: ResolveFn<Order | undefined> = async (
  route,
) => {
  const id = Number(route.paramMap.get('id'));
  const [order] = await inject(DuckDB).query(
    sql`SELECT id, product, amount FROM orders WHERE id = ${id}`,
    // Checks the row, and gives it its type.
    OrderRow,
  );
  return order;
};
// #endregion docs

@Component({
  selector: 'app-resolver',
  imports: [CurrencyPipe],
  template: `
    <div>
      @for (id of [1, 2, 3]; track id) {
        <button type="button" (click)="open(id)">
          Open order {{ id }}
        </button>
      }
    </div>

    @if (order(); as order) {
      <p>
        Order {{ order.id }}: {{ order.product }}
        <b>{{ order.amount | currency }}</b>
      </p>
    }
  `,
})
export class Resolver {
  readonly #route = injectOrderRoute();
  readonly order = signal<Order | undefined>(undefined);

  async open(id: number) {
    this.order.set(await this.#route(id, loadOrder));
  }
}
