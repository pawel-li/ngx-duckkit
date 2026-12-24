import { CurrencyPipe, DatePipe } from '@angular/common';
import { Component, inject } from '@angular/core';
import {
  patchState,
  signalStore,
  withMethods,
  withProps,
  withState,
} from '@ngrx/signals';
import { SqlRowValidationError, sqlResource } from 'ngx-duckkit';
import { z } from 'zod';

// #region docs
const Region = z.enum(['EMEA', 'Americas', 'APAC']);

/** What a row must look like. The rows get their type from it. */
const OrderRow = z.object({
  id: z.number().int(),
  region: Region,
  // A DATE arrives as a number, which this makes a Date.
  ordered_on: z.coerce.date(),
  amount: z.number().positive(),
});

const OrdersStore = signalStore(
  withState({
    region: Region.enum.EMEA as z.infer<typeof Region>,
    sign: 1,
  }),
  withProps(({ region, sign }) => ({
    orders: sqlResource(
      ({ sql }) => sql`
        SELECT id, region, ordered_on, amount * ${sign()} AS amount
        FROM orders
        WHERE region = ${region()}
        ORDER BY id
        LIMIT 5`,
      OrderRow,
      { keepPrevious: true },
    ),
  })),
  withMethods((store) => ({
    // Text from the page goes through the same schema first.
    setRegion: (region: string) =>
      patchState(store, { region: Region.parse(region) }),
    breakRows: (broken: boolean) =>
      patchState(store, { sign: broken ? -1 : 1 }),
  })),
);
// #endregion docs

@Component({
  selector: 'app-ngrx-zod',
  imports: [CurrencyPipe, DatePipe],
  providers: [OrdersStore],
  template: `
    <label>
      Region
      <select #region (change)="store.setRegion(region.value)">
        @for (name of regions; track name) {
          <option [selected]="name === store.region()">
            {{ name }}
          </option>
        }
      </select>
    </label>
    <label>
      <input
        type="checkbox"
        #broken
        (change)="store.breakRows(broken.checked)"
      />
      Make the amounts negative, which the schema does not allow
    </label>

    @if (store.orders.hasValue()) {
      <ul>
        @for (order of store.orders.value(); track order.id) {
          <li>
            {{ order.region }},
            {{ order.ordered_on | date: 'mediumDate' : 'UTC' }}
            <b>{{ order.amount | currency }}</b>
          </li>
        }
      </ul>
    } @else if (store.orders.error(); as error) {
      <pre role="alert">{{ explain(error) }}</pre>
    }
  `,
})
export class NgrxZod {
  readonly store = inject(OrdersStore);
  readonly regions = Region.options;

  /** For a wrong row, Zod has a text that says what is wrong. */
  explain(error: Error) {
    return error instanceof SqlRowValidationError
      ? `Row ${error.index}\n${z.prettifyError(error)}`
      : error.message;
  }
}
