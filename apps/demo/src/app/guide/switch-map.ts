import { CurrencyPipe } from '@angular/common';
import { Component, inject } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { FormControl, ReactiveFormsModule } from '@angular/forms';
import { DuckDB, sql } from 'ngx-duckkit';
import {
  debounceTime,
  finalize,
  from,
  startWith,
  switchMap,
} from 'rxjs';

interface Order {
  id: number;
  product: string;
  amount: number;
}

@Component({
  selector: 'app-switch-map',
  imports: [CurrencyPipe, ReactiveFormsModule],
  template: `
    <input
      type="search"
      placeholder="Search products, for example boots"
      aria-label="Search products"
      [formControl]="search"
    />

    <ul>
      @for (order of orders(); track order.id) {
        <li>
          {{ order.product }} <b>{{ order.amount | currency }}</b>
        </li>
      } @empty {
        <li>No orders</li>
      }
    </ul>
  `,
})
export class SwitchMap {
  // #region docs
  readonly #duckdb = inject(DuckDB);
  readonly search = new FormControl('', { nonNullable: true });

  readonly orders = toSignal(
    this.search.valueChanges.pipe(
      debounceTime(250),
      startWith(''),
      switchMap((text) => {
        const abort = new AbortController();
        const rows = this.#duckdb.query<Order>(
          sql`
            SELECT id, product, amount FROM orders
            WHERE product ILIKE '%' || ${text} || '%'
            ORDER BY id
            LIMIT 5`,
          { signal: abort.signal },
        );
        // Runs when switchMap() goes on to a newer text.
        return from(rows).pipe(finalize(() => abort.abort()));
      }),
    ),
    { initialValue: [] },
  );
  // #endregion docs
}
