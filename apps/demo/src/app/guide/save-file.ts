import { Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { DuckDB, sql } from 'ngx-duckkit';

@Component({
  selector: 'app-save-file',
  imports: [FormsModule],
  template: `
    <div>
      <label>
        Region
        <select [(ngModel)]="region">
          <option>EMEA</option>
          <option>Americas</option>
          <option>APAC</option>
        </select>
      </label>
      <button type="button" (click)="save()">Save as CSV</button>
    </div>
  `,
})
export class SaveFile {
  // #region docs
  readonly #duckdb = inject(DuckDB);
  readonly region = signal('EMEA');

  async save() {
    const file = await this.#duckdb.toFile(
      sql`
        SELECT * FROM orders
        WHERE region = ${this.region()}
        ORDER BY id`,
      'orders.csv',
    );

    const link = document.createElement('a');
    link.href = URL.createObjectURL(file);
    link.download = file.name;
    link.click();
    // Lets go of the file, once the browser has had time for it.
    setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
  }
  // #endregion docs
}
