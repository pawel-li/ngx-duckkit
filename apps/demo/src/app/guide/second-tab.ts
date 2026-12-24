import { Component, computed, inject } from '@angular/core';
import { DuckDB, sql, sqlResource } from 'ngx-duckkit';

// The same database as in kept-notes.ts.
export { appConfig } from './kept-notes';

@Component({
  selector: 'app-second-tab',
  template: `
    @if (inUse()) {
      <p role="alert">
        Your notes are open somewhere else. Close them there first.
      </p>
      <div>
        <button type="button" (click)="notes.reload()">
          Try again
        </button>
      </div>
    } @else if (notes.hasValue()) {
      <p>
        The notes are open here:
        <b>{{ notes.value().length }}</b>
      </p>
    }
  `,
})
export class SecondTab {
  readonly #duckdb = inject(DuckDB);
  readonly notes = sqlResource(sql`FROM notes`);

  readonly inUse = computed(
    () => this.#duckdb.error()?.code === 'storage-in-use',
  );
}
