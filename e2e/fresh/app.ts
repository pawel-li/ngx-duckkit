import { Component, inject, signal } from '@angular/core';
import { DuckDB, sql, toSqlQuery } from 'ngx-duckkit';

// Takes the place of the component that `ng generate application` made, in an app that
// `ng add ngx-duckkit --self-host` has set up. The rest of that app is as they left it.
@Component({
  selector: 'app-root',
  template: `
    <button type="button" (click)="save()">Save</button>
    <p data-testid="read">{{ read() }}</p>
  `,
})
export class App {
  readonly #duckdb = inject(DuckDB);
  readonly #ducks = sql`SELECT 7 AS n, ${'Żuraw'} AS name`;
  readonly read = signal('');

  constructor() {
    this.check().catch((error: unknown) => this.read.set(String(error)));
  }

  /** Has DuckDB write a file in each format, and read it back. */
  private async check(): Promise<void> {
    const db = await this.#duckdb.database();
    const all: string[] = [];
    for (const format of ['csv', 'json', 'parquet']) {
      const file = await this.#duckdb.toFile(this.#ducks, `ducks.${format}`);
      const bytes = new Uint8Array(await file.arrayBuffer());
      await db.registerFileBuffer(file.name, bytes);
      const [row] = await this.#duckdb.query(
        toSqlQuery(`SELECT * FROM '${file.name}'`),
      );
      all.push(`${format}: ${row['n']} ${row['name']}`);
    }
    this.read.set(all.join(', '));
  }

  /** As the docs have it. */
  async save(): Promise<void> {
    const file = await this.#duckdb.toFile(this.#ducks, 'ducks.csv');
    const link = document.createElement('a');
    link.href = URL.createObjectURL(file);
    link.download = file.name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
  }
}
