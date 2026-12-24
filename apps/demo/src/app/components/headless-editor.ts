import {
  Component,
  ViewEncapsulation,
  signal,
} from '@angular/core';
import { DkEditor, sqlRunner } from 'ngx-duckkit-sql-editor';

@Component({
  selector: 'app-headless-editor',
  imports: [DkEditor],
  template: `
    <div
      dkEditor
      #editor="dkEditor"
      class="my-editor"
      [(value)]="text"
      [error]="runner.error()"
      (run)="runner.run($event)"
    ></div>

    <div>
      <button type="button" (click)="editor.submit()">Go</button>
      <button type="button" (click)="editor.insert('product')">
        Insert a name
      </button>
      @if (runner.rows.hasValue()) {
        {{ runner.rows.value().length }} rows
      }
    </div>
  `,
  styles: `
    .my-editor {
      padding: 8px 0;
      border-left: 4px solid teal;
      font: 16px Georgia;
    }
    .my-editor .tok-keyword {
      color: teal;
      font-variant: small-caps;
    }
  `,
  // The words of the SQL are not a part of this template.
  encapsulation: ViewEncapsulation.None,
})
export class HeadlessEditor {
  readonly text = signal('SELECT region, amount FROM orders');
  readonly runner = sqlRunner({ limit: () => 100 });
}
