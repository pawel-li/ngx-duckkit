import { Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { DuckDB, sql, sqlResource } from 'ngx-duckkit';

interface Note {
  id: number;
  body: string;
}

@Component({
  selector: 'app-notes',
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

    @if (notes.hasValue()) {
      <ul>
        @for (note of notes.value(); track note.id) {
          <li>{{ note.body }}</li>
        } @empty {
          <li>No notes yet</li>
        }
      </ul>
    } @else if (notes.error(); as error) {
      <p role="alert">{{ error.message }}</p>
    }
  `,
})
export class Notes {
  // #region docs
  readonly #duckdb = inject(DuckDB);
  readonly draft = signal('');

  // From init: CREATE TABLE notes (id INTEGER, body VARCHAR)
  readonly notes = sqlResource<Note>(
    ({ sql, table }) =>
      sql`SELECT * FROM ${table('notes')} ORDER BY id`,
  );

  async add() {
    const body = this.draft().trim();
    this.draft.set('');
    await this.#duckdb.exec(
      sql`
        INSERT INTO notes
        SELECT coalesce(max(id), 0) + 1, ${body} FROM notes`,
      // The query above names this table, so it runs again.
      { changes: ['notes'] },
    );
  }
  // #endregion docs
}
