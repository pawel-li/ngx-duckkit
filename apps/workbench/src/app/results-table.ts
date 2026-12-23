import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import { SqlColumn, SqlRow } from 'ngx-duckkit';
import { formatValue } from './format';

/** Rows of any shape, as a table. */
@Component({
  selector: 'app-results-table',
  template: `
    <table class="border-collapse font-mono text-xs">
      <thead class="sticky top-0 bg-muted text-muted-foreground">
        <tr>
          <th scope="col" class="border-e border-b border-border px-3 py-1.5">
            <span class="sr-only">Row</span>
          </th>
          @for (column of columns(); track column.name) {
            <th
              scope="col"
              class="border-e border-b border-border px-3 py-1.5 text-start font-medium"
            >
              {{ column.name }}
            </th>
          }
        </tr>
      </thead>
      <tbody>
        @for (row of rows(); track $index) {
          <tr class="hover:bg-accent/50">
            <td
              class="border-e border-b border-border px-3 py-1 text-end text-muted-foreground"
            >
              {{ $index + 1 }}
            </td>
            @for (column of columns(); track column.name) {
              <td
                class="max-w-80 truncate border-e border-b border-border px-3 py-1"
                [class.text-end]="
                  column.type === 'number' || column.type === 'bigint'
                "
              >
                {{ formatValue(row[column.name], column.type) }}
              </td>
            }
          </tr>
        }
      </tbody>
    </table>
    @if (rows().length === 0) {
      <p class="p-4 text-sm text-muted-foreground">No rows.</p>
    }
  `,
  host: { class: 'block overflow-auto' },
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ResultsTable {
  readonly rows = input.required<readonly SqlRow[]>();
  /** Those of the rows, which an empty result has too. */
  readonly columns = input.required<readonly SqlColumn[]>();
  protected readonly formatValue = formatValue;
}
