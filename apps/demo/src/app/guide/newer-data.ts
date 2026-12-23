import { DatePipe } from '@angular/common';
import {
  ApplicationConfig,
  Component,
  inject,
} from '@angular/core';
import {
  DuckDB,
  provideDuckDB,
  sql,
  sqlResource,
} from 'ngx-duckkit';

export const appConfig: ApplicationConfig = {
  providers: [
    provideDuckDB({
      init: ({ connection }) =>
        connection.query(`
          CREATE TABLE orders AS
          SELECT *, now() AS loaded_at
          FROM '${location.origin}/ngx-duckkit/data/orders.csv'`),
    }),
  ],
};

interface Loaded {
  orders: number;
  loaded_at: number;
}

@Component({
  selector: 'app-newer-data',
  imports: [DatePipe],
  template: `
    <div>
      <button type="button" (click)="refresh()">Load again</button>
      @for (info of loaded.value(); track $index) {
        <p>
          {{ info.orders }} orders, loaded at
          <b>{{ info.loaded_at | date: 'mediumTime' }}</b>
        </p>
      }
    </div>
  `,
})
export class NewerData {
  // #region docs
  readonly #duckdb = inject(DuckDB);

  readonly loaded = sqlResource<Loaded>(sql`
    SELECT count(*) AS orders, max(loaded_at) AS loaded_at
    FROM orders`);

  async refresh() {
    const url = `${location.origin}/ngx-duckkit/data/orders.csv`;
    await this.#duckdb.query(sql`
      CREATE OR REPLACE TABLE orders AS
      SELECT *, now() AS loaded_at
      FROM read_csv(${url})`);
    this.loaded.reload();
  }
  // #endregion docs
}
