import { Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { signalStore, withMethods, withProps } from '@ngrx/signals';
import { DuckDB, sql, sqlResource } from 'ngx-duckkit';

interface Task {
  id: number;
  title: string;
}

// #region docs
export const TasksStore = signalStore(
  withProps(() => ({
    tasks: sqlResource<Task>(
      ({ sql, table }) =>
        sql`SELECT * FROM ${table('tasks')} ORDER BY id`,
    ),
  })),
  withMethods((store, duckdb = inject(DuckDB)) => ({
    add: (title: string) =>
      duckdb.exec(
        sql`
          INSERT INTO tasks
          SELECT coalesce(max(id), 0) + 1, ${title} FROM tasks`,
        // The query above names this table, so it runs again.
        { changes: ['tasks'] },
      ),
  })),
);
// #endregion docs

@Component({
  selector: 'app-store-write',
  imports: [FormsModule],
  providers: [TasksStore],
  template: `
    <form (ngSubmit)="add()">
      <input
        type="text"
        name="title"
        aria-label="New task"
        placeholder="Write something"
        [(ngModel)]="draft"
      />
      <button type="submit" [disabled]="!draft().trim()">
        Add
      </button>
    </form>

    <ul>
      @for (task of store.tasks.value(); track task.id) {
        <li>{{ task.title }}</li>
      } @empty {
        <li>Nothing to do</li>
      }
    </ul>
  `,
})
export class StoreWrite {
  readonly store = inject(TasksStore);
  readonly draft = signal('');

  async add() {
    const title = this.draft().trim();
    this.draft.set('');
    await this.store.add(title);
  }
}
