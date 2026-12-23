import { DatePipe } from '@angular/common';
import { Component, signal } from '@angular/core';
import { sqlRunner } from 'ngx-duckkit-sql-editor';
import { SqlEditor } from 'ngx-duckkit-sql-editor/ui';

@Component({
  selector: 'app-columns',
  imports: [DatePipe, SqlEditor],
  template: `
    <dk-sql-editor
      class="min-h-28"
      [(value)]="text"
      [error]="runner.error()"
      [running]="runner.rows.isLoading()"
      (run)="runner.run($event)"
    />

    <!-- #region docs -->
    <table>
      <tr>
        @for (column of runner.columns(); track column.name) {
          <th>{{ column.name }} ({{ column.type }})</th>
        }
      </tr>
      @for (row of runner.rows.value(); track $index) {
        <tr>
          @for (column of runner.columns(); track column.name) {
            <td>
              @if (column.type === 'date') {
                {{
                  $any(row[column.name])
                    | date: 'mediumDate' : 'UTC'
                }}
              } @else {
                {{ row[column.name] }}
              }
            </td>
          }
        </tr>
      }
    </table>
    <!-- #endregion docs -->
  `,
})
export class Columns {
  readonly text = signal(
    'SELECT id, ordered_on, product FROM orders LIMIT 3',
  );
  readonly runner = sqlRunner({ limit: () => 100 });
}
