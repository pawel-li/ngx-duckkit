import { ApplicationConfig, Component } from '@angular/core';
import { provideDuckDB, sqlResource } from 'ngx-duckkit';

// #region docs
export const appConfig: ApplicationConfig = {
  providers: [
    provideDuckDB({
      tables: {
        orders: async ({ signal }) => {
          const url = '/ngx-duckkit/data/orders.csv';
          const response = await fetch(url, { signal });
          const buffer = await response.arrayBuffer();
          return { data: new Uint8Array(buffer), format: 'csv' };
        },
      },
    }),
  ],
};
// #endregion docs

@Component({
  selector: 'app-load-function',
  template: `
    <ul>
      @for (order of orders.value(); track order.id) {
        <li>
          {{ order.product }} <b>{{ order.quantity }}</b>
        </li>
      }
    </ul>
  `,
})
export class LoadFunction {
  readonly orders = sqlResource<{
    id: number;
    product: string;
    quantity: number;
  }>(({ sql }) => sql`SELECT * FROM orders ORDER BY id LIMIT 5`);
}
