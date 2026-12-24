import { Component, signal } from '@angular/core';
import { sqlRunner } from 'ngx-duckkit-sql-editor';
import { SqlEditor } from 'ngx-duckkit-sql-editor/ui';

@Component({
  selector: 'app-query',
  imports: [SqlEditor],
  template: `
    <dk-sql-editor
      [(value)]="text"
      [error]="runner.error()"
      [running]="runner.rows.isLoading()"
      (run)="runner.run($event)"
    />

    @if (runner.rows.hasValue()) {
      <table>
        <tr>
          @for (column of runner.columns(); track column.name) {
            <th>{{ column.name }}</th>
          }
        </tr>
        @for (row of runner.rows.value(); track $index) {
          <tr>
            @for (column of runner.columns(); track column.name) {
              <td>{{ row[column.name] }}</td>
            }
          </tr>
        }
      </table>
    }
  `,
})
export class Query {
  readonly text = signal(`SELECT region, count(*) AS orders
FROM orders
GROUP BY region`);

  readonly runner = sqlRunner({ limit: () => 100 });
}
