import { CurrencyPipe } from '@angular/common';
import { ApplicationConfig, Component } from '@angular/core';
import { provideDuckDB, sqlResource } from 'ngx-duckkit';

// #region docs
export const appConfig: ApplicationConfig = {
  providers: [
    provideDuckDB({
      tables: { orders: '/ngx-duckkit/data/orders.csv' },
      init: ({ connection }) =>
        connection.query(`
          CREATE TABLE totals AS
          SELECT product, sum(amount) AS total
          FROM orders
          GROUP BY product`),
    }),
  ],
};
// #endregion docs

@Component({
  selector: 'app-load-sql',
  imports: [CurrencyPipe],
  template: `
    <ul>
      @for (row of totals.value(); track row.product) {
        <li>
          {{ row.product }} <b>{{ row.total | currency }}</b>
        </li>
      }
    </ul>
  `,
})
export class LoadSql {
  readonly totals = sqlResource<{ product: string; total: number }>(
    ({ sql }) => sql`SELECT * FROM totals ORDER BY total DESC`,
  );
}
