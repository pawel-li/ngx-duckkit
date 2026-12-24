import { CurrencyPipe } from '@angular/common';
import { ApplicationConfig, Component } from '@angular/core';
import { fromHttp, provideDuckDB, sqlResource } from 'ngx-duckkit';

// #region docs
export const appConfig: ApplicationConfig = {
  providers: [
    provideDuckDB({
      tables: {
        orders: '/ngx-duckkit/data/orders.csv',
        regions: fromHttp('/ngx-duckkit/data/regions.csv'),
      },
    }),
  ],
};
// #endregion docs

interface Total {
  region: string;
  manager: string;
  total: number;
}

@Component({
  selector: 'app-load-tables',
  imports: [CurrencyPipe],
  template: `
    <ul>
      @for (row of totals.value(); track row.region) {
        <li>
          {{ row.region }}, {{ row.manager }}
          <b>{{ row.total | currency }}</b>
        </li>
      }
    </ul>
  `,
})
export class LoadTables {
  readonly totals = sqlResource<Total>(
    ({ sql }) => sql`
      SELECT region, manager, sum(amount) AS total
      FROM orders JOIN regions USING (region)
      GROUP BY ALL
      ORDER BY total DESC`,
  );
}
