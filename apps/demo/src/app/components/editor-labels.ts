import {
  Component,
  Injectable,
  inject,
  signal,
} from '@angular/core';
import { sqlRunner } from 'ngx-duckkit-sql-editor';
import {
  SqlEditor,
  SqlEditorLabels,
  provideSqlEditorLabels,
} from 'ngx-duckkit-sql-editor/ui';

// #region docs
const POLISH: SqlEditorLabels = {
  run: 'Uruchom',
  running: 'Trwa…',
  placeholder: 'Wpisz zapytanie SQL',
  label: 'Zapytanie SQL',
  completions: 'Podpowiedzi',
  selectionDeleted: 'Usunięto zaznaczenie',
};

@Injectable({ providedIn: 'root' })
class Language {
  readonly current = signal('pl');
}

@Component({
  selector: 'app-editor-labels',
  imports: [SqlEditor],
  // For the whole app, put it in app.config.ts.
  providers: [
    provideSqlEditorLabels(() =>
      inject(Language).current() === 'pl' ? POLISH : {},
    ),
  ],
  template: `
    <button type="button" (click)="language.current.set('pl')">
      Polski
    </button>
    <button type="button" (click)="language.current.set('en')">
      English
    </button>

    <dk-sql-editor
      [lang]="language.current()"
      [(value)]="text"
      [error]="runner.error()"
      [running]="runner.rows.isLoading()"
      (run)="runner.run($event)"
    />
  `,
})
export class EditorLabels {
  readonly language = inject(Language);
  readonly text = signal('');
  readonly runner = sqlRunner({ limit: () => 100 });
}
// #endregion docs
