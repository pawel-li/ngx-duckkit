import { JsonPipe } from '@angular/common';
import { Component, computed, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import {
  SqlQueryError,
  sqlResource,
  toSqlQuery,
} from 'ngx-duckkit';

@Component({
  selector: 'app-sql-editor',
  imports: [FormsModule, JsonPipe],
  template: `
    <textarea
      aria-label="SQL"
      rows="3"
      [(ngModel)]="text"
    ></textarea>
    <div>
      <button type="button" (click)="submitted.set(text())">
        Run
      </button>
      @for (name of suggestions(); track name) {
        <p>Did you mean {{ name }}?</p>
      }
    </div>

    @if (result.error(); as error) {
      <pre role="alert">{{ error.message }}</pre>
    } @else if (result.hasValue()) {
      <pre>{{ result.value() | json }}</pre>
    }
  `,
})
export class SqlEditor {
  // #region docs
  readonly text = signal('SELECT produc FROM orders LIMIT 3');
  readonly submitted = signal('');

  // The user wrote all of it, so toSqlQuery() takes it as it is.
  readonly result = sqlResource(() =>
    this.submitted() ? toSqlQuery(this.submitted()) : undefined,
  );

  // Only DuckDB's own errors come with suggestions.
  readonly suggestions = computed(() => {
    const error = this.result.error();
    return error instanceof SqlQueryError ? error.candidates : [];
  });
  // #endregion docs
}
