import { JsonPipe } from '@angular/common';
import { Component, computed, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import {
  DuckDBStartError,
  SqlQueryError,
  SqlResultError,
  sqlResource,
  toSqlQuery,
} from 'ngx-duckkit';

@Component({
  selector: 'app-errors',
  imports: [FormsModule, JsonPipe],
  template: `
    <label>
      Run
      <select [(ngModel)]="text">
        <option>SELECT produc FROM orders</option>
        <option>SELECT * FROM order_lines</option>
        <option>SELECT product FORM orders</option>
        <option>SELECT 1 AS id, 2 AS id</option>
        <option>SELECT INTERVAL 1 DAY AS wait</option>
      </select>
    </label>

    <p>{{ advice() }}</p>
    @if (result.error(); as error) {
      <dl>
        <dt>message</dt>
        <dd>
          <pre>{{ error.message }}</pre>
        </dd>
        @for (field of fields; track field) {
          @if ($any(error)[field] !== undefined) {
            <dt>{{ field }}</dt>
            <dd>
              <code>{{ $any(error)[field] | json }}</code>
            </dd>
          }
        }
      </dl>
    }
  `,
})
export class Errors {
  readonly fields = [
    'name',
    'code',
    'kind',
    'subtype',
    'position',
    'identifier',
    'candidates',
    'columns',
  ];

  // #region docs
  readonly text = signal('SELECT produc FROM orders');
  readonly result = sqlResource(() => toSqlQuery(this.text()));

  readonly advice = computed(() => {
    const error = this.result.error();
    if (error instanceof SqlQueryError) {
      const [name] = error.candidates;
      return name ? `Did you mean ${name}?` : 'Check the SQL.';
    }
    if (error instanceof SqlResultError) {
      return `Change these columns: ${error.columns.join(', ')}`;
    }
    if (error instanceof DuckDBStartError) {
      return 'The database did not start in this browser.';
    }
    return error?.message;
  });
  // #endregion docs
}
