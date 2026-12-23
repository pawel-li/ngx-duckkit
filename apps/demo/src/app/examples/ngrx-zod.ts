import { CurrencyPipe, DatePipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import {
  patchState,
  signalStore,
  withMethods,
  withProps,
  withState,
} from '@ngrx/signals';
import { SqlRowValidationError, sqlResource } from 'ngx-duckkit';
import { z } from 'zod';

const Region = z.enum(['EMEA', 'Americas', 'APAC']);

/** What a row must look like. The store's row type comes from here. */
const OrderRow = z.object({
  id: z.number().int(),
  region: Region,
  ordered_on: z.coerce.date(), // DuckDB dates arrive as epoch milliseconds
  amount: z.number().positive(),
});

const OrdersStore = signalStore(
  withState({ region: Region.enum.EMEA as z.infer<typeof Region>, sign: 1 }),
  withProps(({ region, sign }) => ({
    orders: sqlResource(
      ({ sql }) => sql`
        SELECT id, region, ordered_on, amount * ${sign()} AS amount
        FROM orders
        WHERE region = ${region()}
        ORDER BY id
        LIMIT 5`,
      OrderRow,
    ),
  })),
  withMethods((store) => ({
    // Text from the page goes through the same schema before it gets into the state.
    setRegion: (region: string) =>
      patchState(store, { region: Region.parse(region) }),
    breakRows: (broken: boolean) =>
      patchState(store, { sign: broken ? -1 : 1 }),
  })),
);

@Component({
  selector: 'app-ngrx-zod',
  imports: [CurrencyPipe, DatePipe],
  providers: [OrdersStore],
  template: `
    <label>
      Region
      <select #region (change)="store.setRegion(region.value)">
        @for (name of regions; track name) {
          <option [selected]="name === store.region()">{{ name }}</option>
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
            {{ order.ordered_on | date: 'mediumDate' : 'UTC' }}:
            {{ order.amount | currency }}
          </li>
        }
      </ul>
    } @else if (store.orders.error(); as error) {
      <pre class="notice error">{{ explain(error) }}</pre>
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class NgrxZod {
  protected readonly store = inject(OrdersStore);
  protected readonly regions = Region.options;

  /** Zod's own text for a row that does not match, and the message of any other error. */
  protected explain(error: Error): string {
    return error instanceof SqlRowValidationError
      ? `Row ${error.index}\n${z.prettifyError(error)}`
      : error.message;
  }
}
