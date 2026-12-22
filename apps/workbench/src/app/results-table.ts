import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
} from '@angular/core';
import { SqlRow } from 'ngx-duckkit';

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
          @for (column of columns(); track column) {
            <th
              scope="col"
              class="border-e border-b border-border px-3 py-1.5 text-start font-medium"
            >
              {{ column }}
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
            @for (column of columns(); track column) {
              <td
                class="max-w-80 truncate border-e border-b border-border px-3 py-1"
                [class.text-end]="isNumber(row[column])"
              >
                {{ show(row[column]) }}
              </td>
            }
          </tr>
        }
      </tbody>
    </table>
  `,
  host: { class: 'block overflow-auto' },
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ResultsTable {
  readonly rows = input.required<readonly SqlRow[]>();
  protected readonly columns = computed(() =>
    Object.keys(this.rows()[0] ?? {}),
  );

  protected isNumber(value: unknown): boolean {
    return typeof value === 'number';
  }

  protected show(value: unknown): string {
    if (value === null || value === undefined) return 'NULL';
    return typeof value === 'object' ? JSON.stringify(value) : String(value);
  }
}
