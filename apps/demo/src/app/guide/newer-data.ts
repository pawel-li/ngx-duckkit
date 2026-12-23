import { DatePipe } from '@angular/common';
import {
  ApplicationConfig,
  Component,
  inject,
} from '@angular/core';
import { DuckDB, provideDuckDB, sqlResource } from 'ngx-duckkit';

export const appConfig: ApplicationConfig = {
  providers: [
    provideDuckDB({
      tables: { orders: '/ngx-duckkit/data/orders.csv' },
    }),
  ],
};

interface Loaded {
  orders: number;
  read_at: number;
}

@Component({
  selector: 'app-newer-data',
  imports: [DatePipe],
  template: `
    <div>
      <button type="button" (click)="refresh()">Load again</button>
      @for (info of loaded.value(); track $index) {
        <p>
          {{ info.orders }} orders, read at
          <b>{{ info.read_at | date: 'mediumTime' }}</b>
        </p>
      }
    </div>
  `,
})
export class NewerData {
  // #region docs
  readonly #duckdb = inject(DuckDB);

  readonly loaded = sqlResource<Loaded>(
    ({ sql, table }) => sql`
      SELECT count(*) AS orders, now() AS read_at
      FROM ${table('orders')}`,
    // Shows the old rows until the new ones are here.
    { keepPrevious: true },
  );

  refresh() {
    return this.#duckdb.refresh('orders');
  }
  // #endregion docs
}
