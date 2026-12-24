import {
  ApplicationConfig,
  Component,
  inject,
  signal,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import {
  DuckDB,
  opfs,
  provideDuckDB,
  sql,
  sqlResource,
} from 'ngx-duckkit';
import { DUCKDB_2 } from './duckdb-2';

export const appConfig: ApplicationConfig = {
  providers: [
    // #region docs
    provideDuckDB({
      storage: opfs('notes.db'),
      init: ({ connection }) =>
        connection.query(`
          CREATE TABLE IF NOT EXISTS notes (body VARCHAR)`),
      // #endregion docs
      bundles: DUCKDB_2,
      // #region docs
    }),
    // #endregion docs
  ],
};

@Component({
  selector: 'app-kept-notes',
  imports: [FormsModule],
  template: `
    <form (ngSubmit)="add()">
      <input
        type="text"
        name="note"
        aria-label="New note"
        placeholder="Write something"
        [(ngModel)]="draft"
      />
      <button type="submit" [disabled]="!draft().trim()">
        Add
      </button>
    </form>

    @if (notes.error(); as error) {
      <p role="alert">{{ error.message }}</p>
    } @else if (notes.hasValue()) {
      <ul>
        @for (note of notes.value(); track $index) {
          <li>{{ note.body }}</li>
        } @empty {
          <li>No notes yet</li>
        }
      </ul>
      <p>Reload the page: the notes are still here.</p>
    }
  `,
})
export class KeptNotes {
  readonly #duckdb = inject(DuckDB);
  readonly draft = signal('');
  readonly notes = sqlResource<{ body: string }>(
    ({ sql, table }) => sql`FROM ${table('notes')}`,
  );

  async add() {
    const body = this.draft().trim();
    this.draft.set('');
    await this.#duckdb.query(
      sql`INSERT INTO notes VALUES (${body})`,
      { changes: ['notes'] },
    );
  }
}
