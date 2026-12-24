import { Component, inject } from '@angular/core';
import { DuckDB, sql, sqlResource } from 'ngx-duckkit';

interface Task {
  id: number;
  title: string;
}

@Component({
  selector: 'app-remove',
  template: `
    <ul>
      @for (task of tasks.value(); track task.id) {
        <li>
          {{ task.title }}
          <button type="button" (click)="remove(task.id)">
            Done
          </button>
        </li>
      } @empty {
        <li>Nothing to do. Reload the page to start again.</li>
      }
    </ul>
  `,
})
export class Remove {
  // #region docs
  readonly #duckdb = inject(DuckDB);

  readonly tasks = sqlResource<Task>(
    ({ sql, table }) =>
      sql`SELECT * FROM ${table('tasks')} ORDER BY id`,
  );

  remove(id: number) {
    return this.#duckdb.query(
      sql`DELETE FROM tasks WHERE id = ${id}`,
      // The query above names this table, so it runs again.
      { changes: ['tasks'] },
    );
  }
  // #endregion docs
}
