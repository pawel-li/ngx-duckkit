import { CurrencyPipe } from '@angular/common';
import { Component, inject } from '@angular/core';
import {
  patchState,
  signalStore,
  withMethods,
  withProps,
  withState,
} from '@ngrx/signals';
import { sqlResource } from 'ngx-duckkit';

interface Order {
  id: number;
  product: string;
  amount: number;
}

// #region docs
export const OrdersStore = signalStore(
  withState({ region: 'EMEA' }),
  withProps(({ region }) => ({
    orders: sqlResource<Order>(
      ({ sql }) => sql`
        SELECT * FROM orders
        WHERE region = ${region()}
        ORDER BY id
        LIMIT 5`,
      { keepPrevious: true },
    ),
  })),
  withMethods((store) => ({
    setRegion: (region: string) => patchState(store, { region }),
  })),
);
// #endregion docs

@Component({
  selector: 'app-ngrx-store',
  imports: [CurrencyPipe],
  providers: [OrdersStore],
  template: `
    <div>
      @for (region of ['EMEA', 'Americas', 'APAC']; track region) {
        <button
          type="button"
          [attr.aria-pressed]="store.region() === region"
          (click)="store.setRegion(region)"
        >
          {{ region }}
        </button>
      }
    </div>

    <ul>
      @for (order of store.orders.value(); track order.id) {
        <li>
          {{ order.product }} <b>{{ order.amount | currency }}</b>
        </li>
      }
    </ul>
  `,
})
export class NgrxStore {
  readonly store = inject(OrdersStore);
}
