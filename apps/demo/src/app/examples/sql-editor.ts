import {
  ChangeDetectionStrategy,
  Component,
  computed,
  signal,
} from '@angular/core';
import { SqlQueryError, sqlResource, toSqlQuery } from 'ngx-duckkit';

@Component({
  selector: 'app-sql-editor',
  template: `
    <textarea #editor aria-label="SQL" rows="3">
SELECT produc FROM orders LIMIT 3</textarea
    >
    <button type="button" (click)="submitted.set(editor.value)">Run</button>

    @if (result.error(); as error) {
      <pre class="notice error">{{ error.message }}</pre>
      @for (name of suggestions(); track name) {
        <p>Did you mean {{ name }}?</p>
      }
    } @else if (result.hasValue()) {
      <pre>{{ json() }}</pre>
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class SqlEditor {
  protected readonly submitted = signal<string | undefined>(undefined);

  // The whole text is the user's own SQL, so toSqlQuery() takes it as it is.
  protected readonly result = sqlResource(() => {
    const text = this.submitted();
    return text === undefined ? undefined : toSqlQuery(text);
  });

  // Only DuckDB's own errors come with suggestions.
  protected readonly suggestions = computed(() => {
    const error = this.result.error();
    return error instanceof SqlQueryError ? error.candidates : [];
  });

  protected readonly json = computed(() =>
    JSON.stringify(this.result.value(), null, 2),
  );
}
