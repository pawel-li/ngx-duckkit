import { Component, signal } from '@angular/core';
import { sqlResource, tableResource } from 'ngx-duckkit';

interface Column {
  name: string;
  type: string;
  min: string | null;
  max: string | null;
}

@Component({
  selector: 'app-picked-file',
  template: `
    <input
      type="file"
      accept=".csv,.tsv,.parquet,.json"
      aria-label="Data file"
      #input
      (change)="file.set(input.files?.[0])"
    />

    @if (table.error(); as error) {
      <p role="alert">{{ error.message }}</p>
    } @else if (columns.hasValue()) {
      <table>
        <tr>
          <th>Column</th>
          <th>Type</th>
          <th>From</th>
          <th>To</th>
        </tr>
        @for (column of columns.value(); track column.name) {
          <tr>
            <td>{{ column.name }}</td>
            <td>{{ column.type }}</td>
            <td>{{ column.min }}</td>
            <td>{{ column.max }}</td>
          </tr>
        }
      </table>
    }
  `,
})
export class PickedFile {
  // #region docs
  readonly file = signal<File | undefined>(undefined);

  /** A table of the file, for as long as this component lives. */
  readonly table = tableResource(() => this.file());

  readonly columns = sqlResource<Column>(
    ({ sql, chain }) => sql`
      SELECT column_name AS name, column_type AS type, min, max
      FROM (SUMMARIZE ${chain(this.table)})`,
  );
  // #endregion docs
}
