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
    sql`SELECT * FROM tasks ORDER BY id`,
  );

  async remove(id: number) {
    await this.#duckdb.query(
      sql`DELETE FROM tasks WHERE id = ${id}`,
    );
    this.tasks.reload();
  }
  // #endregion docs
}
