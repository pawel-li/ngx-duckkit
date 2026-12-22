import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  signal,
} from '@angular/core';
import { DuckDB, sql, sqlResource } from 'ngx-duckkit';

@Component({
  selector: 'app-csv-viewer',
  template: `
    <input
      type="file"
      accept=".csv"
      aria-label="CSV file"
      #file
      (change)="open(file.files?.[0])"
    />

    @if (error(); as message) {
      <p class="notice error">{{ message }}</p>
    }
    @if (rows.hasValue()) {
      <table>
        <tr>
          @for (column of columns(); track column) {
            <th>{{ column }}</th>
          }
        </tr>
        @for (row of rows.value(); track $index) {
          <tr>
            @for (column of columns(); track column) {
              <td>{{ row[column] }}</td>
            }
          </tr>
        }
      </table>
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class CsvViewer {
  readonly #duckdb = inject(DuckDB);

  /** Counts the files opened. While it is 0 there is no table, and the resource stays idle. */
  readonly #opened = signal(0);
  protected readonly error = signal<string | undefined>(undefined);

  protected readonly rows = sqlResource(({ sql }) =>
    this.#opened() === 0 ? undefined : sql`SELECT * FROM upload LIMIT 10`,
  );
  protected readonly columns = computed(() =>
    this.rows.hasValue() ? Object.keys(this.rows.value()[0] ?? {}) : [],
  );

  protected async open(file: File | undefined): Promise<void> {
    if (!file) return;
    this.error.set(undefined);
    try {
      const db = await this.#duckdb.database();
      // The file stays in the browser: DuckDB reads it from memory under this name.
      await db.registerFileText('upload.csv', await file.text());
      await this.#duckdb.query(
        sql`CREATE OR REPLACE TABLE upload AS FROM read_csv('upload.csv')`,
      );
      // The SQL is the same for every file, so ask for it again.
      if (this.#opened() > 0) this.rows.reload();
      this.#opened.update((n) => n + 1);
    } catch (error) {
      this.error.set(error instanceof Error ? error.message : String(error));
    }
  }
}
