import {
  ApplicationConfig,
  Component,
  inject,
} from '@angular/core';
import {
  DuckDB,
  incremental,
  provideDuckDB,
  sqlResource,
} from 'ngx-duckkit';

export const appConfig: ApplicationConfig = {
  providers: [
    // #region docs
    provideDuckDB({
      tables: {
        stock: {
          source: '/ngx-duckkit/data/stock.csv',
          incremental: incremental({
            // There is no server behind this page, so the answer
            // is always the same. Yours looks at `since`.
            changes: (since) =>
              `/ngx-duckkit/data/changes.csv?since=${since}`,
            key: 'id',
            version: 'version',
            deleted: 'deleted',
          }),
        },
      },
    }),
    // #endregion docs
  ],
};

interface Item {
  id: number;
  product: string;
  in_stock: number;
}

@Component({
  selector: 'app-changed-rows',
  template: `
    <div>
      <button type="button" (click)="refresh()">
        Get the changes
      </button>
    </div>
    <ul>
      @for (item of stock.value(); track item.id) {
        <li>
          {{ item.product }} <b>{{ item.in_stock }}</b>
        </li>
      }
    </ul>
  `,
})
export class ChangedRows {
  // #region docs

  readonly #duckdb = inject(DuckDB);

  readonly stock = sqlResource<Item>(
    ({ sql, table }) =>
      sql`SELECT * FROM ${table('stock')} ORDER BY id`,
    { keepPrevious: true },
  );

  refresh() {
    return this.#duckdb.refresh('stock');
  }
  // #endregion docs
}
