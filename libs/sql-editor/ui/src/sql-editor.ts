import {
  ChangeDetectionStrategy,
  Component,
  InjectionToken,
  Injector,
  Provider,
  Signal,
  booleanAttribute,
  computed,
  inject,
  input,
  model,
  output,
  runInInjectionContext,
  signal,
  viewChild,
} from '@angular/core';
import { EditorState, Extension } from '@codemirror/state';
import {
  DkEditor,
  SqlCompletion,
  SqlEditorError,
  SqlRunRequest,
} from 'ngx-duckkit-sql-editor';
import { twMerge } from 'tailwind-merge';

/** The parts of the component that `classes` can restyle. */
export type SqlEditorPart = 'toolbar' | 'run' | 'editor' | 'error';

/** The words of the component. */
export interface SqlEditorLabels {
  /** The Run button, and what it says while a query runs. */
  readonly run: string;
  readonly running: string;
  /** In an empty editor. The `placeholder` input wins over it. */
  readonly placeholder: string;
  /** The name of the editor for screen readers. The `label` input wins over it. */
  readonly label: string;
  /** For screen readers: the name of the list of suggestions. */
  readonly completions: string;
  /** For screen readers: said when someone deletes what they selected. */
  readonly selectionDeleted: string;
}

/**
 * Gives `<dk-sql-editor>` words in another language. Labels that you leave out stay English. A function can
 * read signals and use `inject()`: the text on the page follows the signals.
 *
 * @example
 * ```ts
 * provideSqlEditorLabels(() => (inject(Language).current() === 'pl' ? POLISH : {}));
 * ```
 */
export function provideSqlEditorLabels(
  labels: Partial<SqlEditorLabels> | (() => Partial<SqlEditorLabels>),
): Provider {
  return {
    provide: LABELS,
    useFactory: () => {
      const injector = inject(Injector);
      return computed(() => ({
        ...ENGLISH,
        ...(typeof labels === 'function'
          ? runInInjectionContext(injector, labels)
          : labels),
      }));
    },
  };
}

/**
 * An SQL editor with a toolbar and a Run button. Content goes into the toolbar.
 *
 * Restyle it with your theme's colors, with `class` and `classes`, or by copying this file into
 * your app: `ng generate ngx-duckkit:copy sql-editor`.
 */
@Component({
  selector: 'dk-sql-editor',
  imports: [DkEditor],
  template: `
    <div data-slot="toolbar" [class]="part('toolbar')">
      <div class="flex min-w-0 flex-1 items-center gap-1">
        <ng-content />
      </div>
      <!-- Not 'disabled', which would take the focus from it while a query runs. -->
      <button
        type="button"
        data-slot="run"
        [class]="part('run')"
        [attr.aria-disabled]="running() || null"
        (click)="editor.submit()"
      >
        <svg
          class="size-3"
          viewBox="0 0 12 12"
          fill="currentColor"
          aria-hidden="true"
        >
          <path d="M2 1.5v9L10.5 6z" />
        </svg>
        <span aria-live="polite">{{
          running() ? labels().running : labels().run
        }}</span>
      </button>
    </div>
    <div
      dkEditor
      dir="ltr"
      #editor="dkEditor"
      data-slot="editor"
      [class]="part('editor')"
      [(value)]="value"
      [completion]="completion()"
      [error]="error()"
      [placeholder]="placeholder() ?? labels().placeholder"
      [label]="label() ?? labels().label"
      [extensions]="editorExtensions()"
      [readOnly]="readOnly()"
      (run)="onRun($event)"
    ></div>
    @if (error(); as error) {
      <p
        role="alert"
        dir="auto"
        data-slot="error"
        [class]="part('error')"
        [textContent]="error.message"
      ></p>
    }
  `,
  host: { 'data-slot': 'sql-editor', '[class]': 'root()' },
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class SqlEditor {
  readonly value = model('');
  readonly completion = input<SqlCompletion>({});
  readonly error = input<SqlEditorError | undefined>(undefined);
  readonly running = input(false, { transform: booleanAttribute });
  readonly readOnly = input(false, { transform: booleanAttribute });
  /** Extra CodeMirror extensions, combined with the component's own phrases. */
  readonly extensions = input<Extension>([]);
  /** In place of the ones in the labels. */
  readonly placeholder = input<string>();
  readonly label = input<string>();
  /** Classes for the component itself. They win over the ones here. */
  readonly userClass = input('', { alias: 'class' });
  /** Classes for its parts, which win over the ones here. */
  readonly classes = input<Partial<Record<SqlEditorPart, string>>>({});

  readonly run = output<SqlRunRequest>();

  /** The headless editor inside, for `insert()`, `focus()` and the CodeMirror view. */
  readonly editor = viewChild.required(DkEditor);

  protected readonly labels = inject(LABELS);
  /** What CodeMirror says by itself. */
  protected readonly phrases = computed(() => {
    const { completions, selectionDeleted } = this.labels();
    return EditorState.phrases.of({
      Completions: completions,
      'Selection deleted': selectionDeleted,
    });
  });
  protected readonly editorExtensions = computed<Extension>(() => [
    this.phrases(),
    this.extensions(),
  ]);
  protected readonly root = computed(() =>
    twMerge(
      'flex min-h-40 flex-col overflow-hidden rounded-lg border border-border bg-background text-foreground',
      this.userClass(),
    ),
  );

  /** Replaces the current selection with `text` and keeps the cursor right after it. */
  insert(text: string): void {
    this.editor().insert(text);
  }

  /** Moves keyboard focus into the editor. */
  focus(): void {
    this.editor().focus();
  }

  /** Emits the current selection or full query text through `run`. */
  submit(): void {
    this.editor().submit();
  }

  /** The key does nothing while a query runs, as the button: held down, it would run on and on. */
  protected onRun(request: SqlRunRequest): void {
    if (!this.running()) this.run.emit(request);
  }

  protected part(part: SqlEditorPart): string {
    return twMerge(STYLES[part], this.classes()[part]);
  }
}

const STYLES: Record<SqlEditorPart, string> = {
  toolbar:
    'flex items-center gap-2 border-b border-border bg-muted/50 px-2 py-1.5',
  run: 'inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-md bg-primary px-3 py-1.5 text-sm font-medium text-primary-foreground hover:bg-primary/90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring aria-disabled:cursor-default aria-disabled:opacity-50',
  editor: [
    'min-h-0 flex-1 overflow-auto font-mono text-sm leading-6',
    // The editor fills the space, so a click anywhere in it puts the cursor there.
    '[&_.cm-editor]:h-full',
    // With the background of the component, so that a long line scrolls under the numbers unseen.
    'bg-inherit [&_:is(.cm-editor,.cm-scroller)]:bg-inherit [&_.cm-gutters]:bg-inherit!',
    '[&_.cm-gutters]:text-muted-foreground!',
    '[&_.cm-selectionBackground]:bg-primary/20!',
    '[&_.cm-placeholder]:text-muted-foreground!',
    '[&_.cm-tooltip]:rounded-md [&_.cm-tooltip]:border-border! [&_.cm-tooltip]:bg-popover! [&_.cm-tooltip]:text-popover-foreground! [&_.cm-tooltip]:shadow-md',
    // The marked suggestion keeps the round corners, and keywords have no emoji.
    '[&_.cm-tooltip>ul]:rounded-[inherit] [&_.cm-completionIcon-keyword]:after:hidden',
    '[&_[aria-selected=true]]:bg-primary! [&_[aria-selected=true]]:text-primary-foreground!',
    '[&_.tok-keyword]:font-semibold [&_.tok-keyword]:text-syntax-keyword',
    '[&_.tok-string]:text-syntax-string [&_.tok-string2]:text-syntax-string',
    '[&_.tok-number]:text-syntax-number [&_.tok-bool]:text-syntax-number',
    '[&_.tok-typeName]:text-syntax-type',
    '[&_.tok-comment]:text-muted-foreground [&_.tok-comment]:italic',
  ].join(' '),
  error:
    'max-h-32 overflow-auto border-t border-destructive/30 bg-destructive/10 px-3 py-2 font-mono text-xs whitespace-pre-wrap text-destructive',
};

const ENGLISH: SqlEditorLabels = {
  run: 'Run',
  running: 'Running…',
  placeholder: 'SELECT …',
  label: 'SQL',
  completions: 'Completions',
  selectionDeleted: 'Selection deleted',
};

const LABELS = new InjectionToken<Signal<SqlEditorLabels>>('SqlEditorLabels', {
  factory: () => signal(ENGLISH),
});
