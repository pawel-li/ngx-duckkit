import { Component, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { sqlRunner } from 'ngx-duckkit-sql-editor';
import { SqlEditor } from 'ngx-duckkit-sql-editor/ui';

@Component({
  selector: 'app-styles',
  imports: [FormsModule, SqlEditor],
  template: `
    <div>
      <label>
        Color
        <input type="color" [(ngModel)]="color" />
      </label>
      <label>
        Corners
        <input
          type="range"
          max="1.5"
          step="0.1"
          [(ngModel)]="corners"
        />
      </label>
    </div>

    <!-- #region docs -->
    <dk-sql-editor
      style="--primary-foreground: white"
      [style.--primary]="color()"
      [style.--radius.rem]="corners()"
      class="min-h-32"
      [classes]="{ toolbar: 'bg-primary/10', run: 'px-5' }"
      [(value)]="text"
      [running]="runner.rows.isLoading()"
      (run)="runner.run($event)"
    />
    <!-- #endregion docs -->
    @if (runner.rows.hasValue()) {
      <p>{{ runner.rows.value().length }} rows</p>
    }
  `,
})
export class Styles {
  readonly color = signal('#9a4a26');
  readonly corners = signal(1);
  readonly text = signal('SELECT * FROM orders');
  readonly runner = sqlRunner({ limit: () => 100 });
}
