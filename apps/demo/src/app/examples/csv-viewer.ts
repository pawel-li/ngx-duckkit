import { Component, computed, inject, signal } from '@angular/core';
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

    @if (problem(); as message) {
      <p role="alert">{{ message }}</p>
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
})
export class CsvViewer {
  // #region docs
  readonly #duckdb = inject(DuckDB);
  readonly #opened = signal(false);
  readonly problem = signal('');

  readonly rows = sqlResource(({ sql, table }) =>
    // Before the first file there is no table to read.
    this.#opened()
      ? sql`FROM ${table('upload')} LIMIT 10`
      : undefined,
  );
  readonly columns = computed(() =>
    this.rows.hasValue()
      ? Object.keys(this.rows.value()[0] ?? {})
      : [],
  );

  async open(file: File | undefined) {
    if (!file) return;
    this.problem.set('');
    try {
      const db = await this.#duckdb.database();
      // DuckDB finds the text under this name.
      await db.registerFileText('upload.csv', await file.text());
      await this.#duckdb.query(
        sql`
          CREATE OR REPLACE TABLE upload AS
          FROM read_csv('upload.csv')`,
        // The query above then shows the new file.
        { changes: ['upload'] },
      );
      this.#opened.set(true);
    } catch (error) {
      this.problem.set((error as Error).message);
    }
  }
  // #endregion docs
}
