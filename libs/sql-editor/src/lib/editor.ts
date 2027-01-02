import {
  DestroyRef,
  Directive,
  ElementRef,
  Injector,
  Signal,
  afterNextRender,
  booleanAttribute,
  effect,
  inject,
  input,
  model,
  output,
  signal,
  untracked,
} from '@angular/core';
import {
  Completion,
  autocompletion,
  closeBrackets,
  closeBracketsKeymap,
  completionKeymap,
} from '@codemirror/autocomplete';
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
import { SQLNamespace, sql } from '@codemirror/lang-sql';
import { bracketMatching, syntaxHighlighting } from '@codemirror/language';
import { setDiagnostics } from '@codemirror/lint';
import {
  Compartment,
  EditorState,
  Extension,
  Prec,
  Transaction,
} from '@codemirror/state';
import {
  EditorView,
  drawSelection,
  keymap,
  lineNumbers,
  placeholder,
} from '@codemirror/view';
import { classHighlighter } from '@lezer/highlight';
import { RESERVED, duckdbDialect } from './dialect';
import { SqlCompletion, SqlEditorError, SqlRunRequest } from './types';

/** The font and the colors of the page, in place of CodeMirror's own. */
const INHERIT_LOOK = EditorView.theme({
  '&.cm-focused': { outline: 'none' },
  '.cm-scroller': { fontFamily: 'inherit', lineHeight: 'inherit' },
  '.cm-tooltip.cm-tooltip-autocomplete > ul': { fontFamily: 'inherit' },
  '.cm-content': { caretColor: 'currentColor' },
  '.cm-cursor': { borderLeftColor: 'currentColor' },
  '.cm-gutters': {
    background: 'transparent',
    color: 'inherit',
    border: 'none',
  },
});

/**
 * Turns an element into an SQL editor, with highlighting, completion and error marks. It has no
 * look of its own: it takes the element's font and colors, and marks the parts of the SQL with
 * classes such as `tok-keyword`, `tok-string` and `tok-comment`.
 *
 * Ctrl+Enter, or Cmd+Enter on a Mac, runs the selection, or everything when nothing is selected.
 */
@Directive({ selector: '[dkEditor]', exportAs: 'dkEditor' })
export class DkEditor {
  readonly value = model('');
  /** The tables and columns to suggest: `databaseSchema().completion()` gives them. */
  readonly completion = input<SqlCompletion>({});
  /** Marks the place of an error. The mark moves with the text until the next one. */
  readonly error = input<SqlEditorError | undefined>(undefined);
  readonly readOnly = input(false, { transform: booleanAttribute });
  readonly placeholder = input('');
  /** The accessible name. */
  readonly label = input('SQL');
  /** More CodeMirror extensions, which win over the editor's own: keys, themes, linters. */
  readonly extensions = input<Extension>([]);

  /** Someone asked to run the SQL, by key or through `submit()`. */
  readonly run = output<SqlRunRequest>();

  readonly #injector = inject(Injector);
  readonly #history = new Compartment();
  readonly #view = signal<EditorView | undefined>(undefined);
  /** The CodeMirror view, for anything this directive does not cover. `undefined` until rendered. */
  readonly view = this.#view.asReadonly();

  constructor() {
    const host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
    const destroyRef = inject(DestroyRef);

    // Never on the server, where there is no DOM to edit.
    afterNextRender(() => {
      const view = new EditorView({ parent: host, state: this.#state() });
      destroyRef.onDestroy(() => view.destroy());
      this.#view.set(view);
    });

    effect(() => {
      const value = this.value();
      const view = this.#view();
      if (!view || view.state.doc.toString() === value) return;
      view.dispatch({
        changes: { from: 0, to: view.state.doc.length, insert: value },
        // Undo is for what the person typed, not for text the app put in its place.
        annotations: Transaction.addToHistory.of(false),
        // What they typed before was another text: undoing it would put parts of that in this one.
        effects: this.#history.reconfigure([]),
      });
      view.dispatch({ effects: this.#history.reconfigure(history()) });
    });

    effect(() => {
      const error = this.error();
      const view = this.#view();
      if (view) view.dispatch(setDiagnostics(view.state, mark(view, error)));
    });
  }

  /** Emits `run`, as the key does. */
  submit(): void {
    const view = untracked(this.#view);
    if (!view) return;
    const { state } = view;
    const { from, to, empty } = state.selection.main;
    this.run.emit(
      empty
        ? { text: state.doc.toString(), from: 0 }
        : { text: state.sliceDoc(from, to), from },
    );
  }

  /** Puts text in place of the selection, or at the cursor, and moves the cursor after it. */
  insert(text: string): void {
    const view = untracked(this.#view);
    if (!view) return;
    view.dispatch(view.state.replaceSelection(text), { scrollIntoView: true });
    view.focus();
  }

  focus(): void {
    untracked(this.#view)?.focus();
  }

  #state(): EditorState {
    return EditorState.create({
      doc: untracked(this.value),
      extensions: [
        this.#follow(this.extensions, (extensions) => Prec.high(extensions)),
        Prec.high(
          keymap.of([
            {
              key: 'Mod-Enter',
              run: () => {
                this.submit();
                return true;
              },
            },
          ]),
        ),
        INHERIT_LOOK,
        lineNumbers(),
        this.#history.of(history()),
        drawSelection(),
        bracketMatching(),
        closeBrackets(),
        autocompletion(),
        syntaxHighlighting(classHighlighter),
        keymap.of([
          ...closeBracketsKeymap,
          ...defaultKeymap,
          ...historyKeymap,
          ...completionKeymap,
        ]),
        this.#follow(this.completion, (schema) =>
          sql({
            dialect: duckdbDialect,
            schema: quoteNames(schema),
            defaultSchema: 'main',
          }),
        ),
        this.#follow(this.readOnly, (readOnly) => [
          EditorState.readOnly.of(readOnly),
          EditorView.editable.of(!readOnly),
        ]),
        this.#follow(this.placeholder, (text) =>
          text ? placeholder(text) : [],
        ),
        this.#follow(this.label, (label) =>
          EditorView.contentAttributes.of({
            'aria-label': label,
            // Without it a read-only editor cannot be reached by keyboard, to scroll or copy.
            tabindex: '0',
          }),
        ),
        EditorView.updateListener.of((update) => {
          if (update.docChanged) this.value.set(update.state.doc.toString());
        }),
      ],
    });
  }

  /** An extension that is made again when an input changes. */
  #follow<T>(source: Signal<T>, extension: (value: T) => Extension): Extension {
    const compartment = new Compartment();
    let shown = untracked(source);
    effect(
      () => {
        const value = source();
        const view = this.#view();
        if (!view || value === shown) return;
        shown = value;
        view.dispatch({ effects: compartment.reconfigure(extension(value)) });
      },
      { injector: this.#injector },
    );
    return compartment.of(extension(shown));
  }
}

/**
 * The names with quotes where SQL needs them. CodeMirror adds them by itself to names with other
 * characters than letters, but not to words such as `order`, and it does not double the quotes
 * inside a name.
 */
function quoteNames(names: SqlCompletion | readonly string[]): SQLNamespace {
  if (isColumns(names)) {
    return names.map((name) => quoted(name, 'property') ?? name);
  }
  return Object.fromEntries(
    Object.entries(names).map(([name, under]) => {
      const children = quoteNames(under);
      const self = quoted(name.replaceAll('\\.', '.'), 'type');
      return [name, self ? { self, children } : children];
    }),
  );
}

/** `Array.isArray()` does not narrow a readonly array. */
function isColumns(
  names: SqlCompletion | readonly string[],
): names is readonly string[] {
  return Array.isArray(names);
}

function quoted(name: string, type: string): Completion | undefined {
  return RESERVED.has(name.toLowerCase()) || name.includes('"')
    ? { label: name, type, apply: `"${name.replaceAll('"', '""')}"` }
    : undefined;
}

/** The word at the error, or one character where there is no word. */
function mark(view: EditorView, error: SqlEditorError | undefined) {
  if (error?.position === undefined) return [];
  const { doc } = view.state;
  const at = Math.max(0, Math.min(error.position, doc.length));
  const word = view.state.wordAt(at);
  const from = word?.from ?? Math.max(0, Math.min(at, doc.length - 1));
  const to = word?.to ?? Math.min(from + 1, doc.length);
  return [{ from, to, severity: 'error' as const, message: error.message }];
}
