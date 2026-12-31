import { Component, computed, signal } from '@angular/core';
import {
  SqlRowValidationError,
  isSqlRowValidationError,
  parseRows,
} from 'ngx-duckkit';
import { sqlRunner } from 'ngx-duckkit-sql-editor';
import { SqlEditor } from 'ngx-duckkit-sql-editor/ui';
import { z } from 'zod';

// #region docs
const Order = z.object({
  id: z.number().int(),
  region: z.enum(['EMEA', 'Americas', 'APAC']),
  amount: z.number().positive(),
});

// #endregion docs

@Component({
  selector: 'app-checked-rows',
  imports: [SqlEditor],
  template: `
    <dk-sql-editor
      class="min-h-36"
      [(value)]="text"
      [completion]="{ orders: columns }"
      [error]="runner.error()"
      [running]="runner.rows.isLoading()"
      (run)="runner.run($event)"
    />

    @if (runner.rows.hasValue()) {
      @if (wrong(); as error) {
        <pre role="alert">{{ explain(error) }}</pre>
      } @else {
        <p role="status">✓ Every row is an order</p>
      }
      <table>
        <tr>
          @for (column of runner.columns(); track column.name) {
            <th>{{ column.name }}</th>
          }
        </tr>
        @for (row of runner.rows.value(); track $index) {
          <tr [class.text-destructive]="$index === wrong()?.index">
            @for (column of runner.columns(); track column.name) {
              <td>{{ row[column.name] }}</td>
            }
          </tr>
        }
      </table>
    }
  `,
})
export class CheckedRows {
  readonly text = signal(`SELECT id, region, amount - 50 AS amount
FROM orders
LIMIT 5`);
  readonly columns = Object.keys(Order.shape);

  // #region docs
  readonly runner = sqlRunner({ limit: () => 100 });

  /** The first row that is not an order. */
  readonly wrong = computed(() => {
    const { rows } = this.runner;
    try {
      if (rows.hasValue()) parseRows(rows.value(), Order);
      return undefined;
    } catch (error) {
      if (isSqlRowValidationError(error)) return error;
      throw error;
    }
  });
  // #endregion docs

  explain(error: SqlRowValidationError) {
    return `Row ${error.index + 1}\n${z.prettifyError(error)}`;
  }
}
