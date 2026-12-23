import {
  ChangeDetectionStrategy,
  Component,
  inject,
  signal,
} from '@angular/core';
import { DuckDB, sql, sqlResource } from 'ngx-duckkit';

// The table comes from init: CREATE TABLE notes (id INTEGER, body VARCHAR)
@Component({
  selector: 'app-notes',
  template: `
    <input
      type="text"
      aria-label="New note"
      [value]="draft()"
      #box
      (input)="draft.set(box.value)"
    />
    <button type="button" [disabled]="!draft().trim()" (click)="add()">
      Add
    </button>

    <ul>
      @for (note of notes.value(); track note.id) {
        <li>{{ note.body }}</li>
      } @empty {
        <li>No notes yet</li>
      }
    </ul>
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class Notes {
  readonly #duckdb = inject(DuckDB);
  protected readonly draft = signal('');

  protected readonly notes = sqlResource<{ id: number; body: string }>(
    ({ sql, table }) => sql`SELECT id, body FROM ${table('notes')} ORDER BY id`,
    { defaultValue: [] },
  );

  protected async add(): Promise<void> {
    const body = this.draft().trim();
    this.draft.set('');
    await this.#duckdb.query(
      sql`INSERT INTO notes SELECT coalesce(max(id), 0) + 1, ${body} FROM notes`,
      // Every resource that names the table with table() runs again.
      { changes: ['notes'] },
    );
  }
}
