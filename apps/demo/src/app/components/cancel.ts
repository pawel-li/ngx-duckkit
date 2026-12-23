import { Component, signal } from '@angular/core';
import { sqlRunner } from 'ngx-duckkit-sql-editor';
import { SqlEditor } from 'ngx-duckkit-sql-editor/ui';

@Component({
  selector: 'app-cancel',
  imports: [SqlEditor],
  template: `
    <!-- #region docs -->
    <dk-sql-editor
      [(value)]="text"
      [error]="runner.error()"
      [running]="runner.rows.isLoading()"
      (run)="runner.run($event)"
    >
      @if (runner.rows.isLoading()) {
        <button
          type="button"
          class="ms-auto cursor-pointer px-2 text-sm"
          (click)="runner.cancel()"
        >
          Cancel
        </button>
      }
    </dk-sql-editor>
    <!-- #endregion docs -->
    <p>
      The resource is <b>{{ runner.rows.status() }}</b>
    </p>
  `,
})
export class Cancel {
  readonly runner = sqlRunner({ limit: () => 100 });
  readonly text = signal(`-- This would run for hours.
SELECT sum(sqrt(a.i * b.i)) AS total
FROM range(3000000) a(i), range(3000000) b(i)`);
}
