import { Component, inject, resource } from '@angular/core';
import { DuckDB, tableToColumns } from 'ngx-duckkit';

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
    loader: async () => {
      const connection = await this.#duckdb.connection();
      return tableToColumns(
        await connection.query('FROM orders LIMIT 0'),
      );
    },
  });
  // #endregion docs
}
