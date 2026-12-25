import { Component, inject, resource } from '@angular/core';
import { DuckDB, sql, tableToColumns } from 'ngx-duckkit';

@Component({
  selector: 'app-columns',
  template: `
    <table>
      <tr>
        <th>name</th>
        <th>type</th>
      </tr>
      @for (column of columns.value(); track column.name) {
        <tr>
          <td>{{ column.name }}</td>
          <td>{{ column.type }}</td>
        </tr>
      }
    </table>
  `,
})
export class Columns {
  // #region docs
  readonly #duckdb = inject(DuckDB);

  readonly columns = resource({
    loader: async ({ abortSignal }) =>
      tableToColumns(
        await this.#duckdb.queryArrow(sql`FROM orders LIMIT 0`, {
          signal: abortSignal,
        }),
      ),
  });
  // #endregion docs
}
