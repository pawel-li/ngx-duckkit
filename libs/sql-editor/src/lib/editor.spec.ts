import { Component, signal, viewChild } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import {
  closeCompletion,
  completionStatus,
  currentCompletions,
  startCompletion,
} from '@codemirror/autocomplete';
import { undo } from '@codemirror/commands';
import { diagnosticCount, forEachDiagnostic } from '@codemirror/lint';
import { Extension } from '@codemirror/state';
import { EditorView, keymap } from '@codemirror/view';
import { DkEditor } from './editor';
import { SqlCompletion, SqlEditorError, SqlRunRequest } from './types';

@Component({
  imports: [DkEditor],
  template: `<div
    dkEditor
    [(value)]="value"
    [completion]="completion()"
    [error]="error()"
    [readOnly]="readOnly()"
    [placeholder]="placeholder()"
    [label]="label()"
    [extensions]="extensions()"
    (run)="runs.push($event)"
  ></div>`,
})
class Host {
  readonly value = signal('SELECT 1');
  readonly completion = signal<SqlCompletion>({});
  readonly error = signal<SqlEditorError | undefined>(undefined);
  readonly readOnly = signal(false);
  readonly placeholder = signal('');
  readonly label = signal('SQL');
  readonly extensions = signal<Extension>([]);
  readonly runs: SqlRunRequest[] = [];
  readonly editor = viewChild.required(DkEditor);
}

describe('DkEditor', () => {
  let fixture: ComponentFixture<Host>;
  let host: Host;
  let view: EditorView;

  beforeEach(async () => {
    fixture = TestBed.createComponent(Host);
    host = fixture.componentInstance;
    await fixture.whenStable();
    view = host.editor().view() as EditorView;
  });

  const content = () =>
    fixture.nativeElement.querySelector('.cm-content') as HTMLElement;
  const text = () => view.state.doc.toString();
  const press = (key: string, init: KeyboardEventInit = {}) =>
    content().dispatchEvent(
      new KeyboardEvent('keydown', {
        key,
        bubbles: true,
        cancelable: true,
        ...init,
      }),
    );

  it('shows the value, and follows it', async () => {
    expect(text()).toBe('SELECT 1');
    host.value.set('SELECT 2');
    await fixture.whenStable();
    expect(text()).toBe('SELECT 2');
  });

  it('writes what is typed to the value, and keeps the cursor', async () => {
    view.dispatch({
      changes: { from: 8, insert: '0' },
      selection: { anchor: 9 },
    });
    await fixture.whenStable();
    expect(host.value()).toBe('SELECT 10');
    expect(view.state.selection.main.head).toBe(9);
  });

  it('does not undo what the app set', async () => {
    view.dispatch({ changes: { from: 8, insert: '0' } });
    host.value.set('FROM ducks');
    await fixture.whenStable();
    undo(view);
    expect(text()).toBe('FROM ducks');
  });

  it('does not bring back text from before the app put other text in', async () => {
    // As when someone clears a query, opens another tab and presses Ctrl+Z.
    view.dispatch({ changes: { from: 0, to: 8, insert: '' } });
    await fixture.whenStable();
    host.value.set('FROM ducks');
    await fixture.whenStable();
    undo(view);
    expect(text()).toBe('FROM ducks');

    view.dispatch({ changes: { from: 10, insert: ';' } });
    undo(view);
    expect(text()).toBe('FROM ducks');
  });

  it('does not take common column names for keywords', async () => {
    host.value.set('SELECT name, id, value, type, year');
    await fixture.whenStable();
    const keywords = fixture.nativeElement.querySelectorAll('.tok-keyword');
    expect(keywords).toHaveLength(1);
  });

  it('marks keywords and strings with classes', async () => {
    host.value.set("SELECT 'x' QUALIFY");
    await fixture.whenStable();
    const marked = (name: string) =>
      [...fixture.nativeElement.querySelectorAll(name)].map(
        (e) => e.textContent,
      );
    expect(marked('.tok-keyword')).toEqual(['SELECT', 'QUALIFY']);
    expect(marked('.tok-string')).toEqual(["'x'"]);
  });

  it('runs everything on Ctrl+Enter, without adding a line', () => {
    press('Enter', { ctrlKey: true });
    expect(host.runs).toEqual([{ text: 'SELECT 1', from: 0 }]);
    expect(text()).toBe('SELECT 1');
  });

  it('runs only the selection, with where it starts', () => {
    view.dispatch({ selection: { anchor: 8, head: 7 } });
    host.editor().submit();
    expect(host.runs).toEqual([{ text: '1', from: 7 }]);
  });

  it('inserts text in place of the selection', async () => {
    view.dispatch({ selection: { anchor: 7, head: 8 } });
    host.editor().insert('"a"');
    await fixture.whenStable();
    expect(host.value()).toBe('SELECT "a"');
    expect(view.state.selection.main.head).toBe(10);
  });

  it('marks the word at an error, and takes the mark away', async () => {
    host.value.set('SELECT nope FROM a');
    host.error.set({ message: 'Not found', position: 7 });
    await fixture.whenStable();
    const marks: unknown[] = [];
    forEachDiagnostic(view.state, (d, from, to) =>
      marks.push([d.message, from, to]),
    );
    expect(marks).toEqual([['Not found', 7, 11]]);

    host.error.set(undefined);
    await fixture.whenStable();
    expect(diagnosticCount(view.state)).toBe(0);
  });

  it.each([
    ['at the end of the text', 'SELECT', 6],
    ['past the end of the text', 'SELECT', 99],
    ['in empty text', '', 0],
    ['on a symbol', 'SELECT )', 7],
  ])('takes an error %s', async (_, value, position) => {
    host.value.set(value);
    host.error.set({ message: 'No', position });
    await fixture.whenStable();
    expect(diagnosticCount(view.state)).toBe(1);
  });

  it('clamps a negative error position safely to the start of the text', async () => {
    host.value.set('SELECT 1');
    host.error.set({ message: 'err', position: -1 });
    await fixture.whenStable();
    const marks: unknown[] = [];
    forEachDiagnostic(view.state, (d, from, to) =>
      marks.push([d.message, from, to]),
    );
    expect(marks).toEqual([['err', 0, 6]]);
  });

  it('marks nothing for an error without a place', async () => {
    host.error.set({ message: 'No' });
    await fixture.whenStable();
    expect(diagnosticCount(view.state)).toBe(0);
  });

  it('suggests tables and columns, also ones that come later', async () => {
    const suggestions = async (value: string) => {
      host.value.set(value);
      await fixture.whenStable();
      view.dispatch({ selection: { anchor: value.length } });
      // The suggestions for the text before may still be there.
      closeCompletion(view);
      startCompletion(view);
      await vi.waitUntil(() => completionStatus(view.state) === 'active');
      return currentCompletions(view.state).map((c) => c.label);
    };
    host.completion.set({ orders: ['amount'], s2: { trips: ['km'] } });
    expect(await suggestions('SELECT * FROM or')).toContain('orders');
    expect(await suggestions('SELECT orders.')).toEqual(['amount']);
    expect(await suggestions('SELECT * FROM s2.')).toEqual(['trips']);
  });

  it('quotes the names that SQL needs quoted', async () => {
    host.completion.set({
      order: ['group', 'a"b', 'id'],
      s2: { table: ['x'] },
    });
    const accept = async (value: string, label: string) => {
      host.value.set(value);
      await fixture.whenStable();
      view.dispatch({ selection: { anchor: value.length } });
      // The suggestions for the text before may still be there.
      closeCompletion(view);
      startCompletion(view);
      await vi.waitUntil(() => completionStatus(view.state) === 'active');
      const found = currentCompletions(view.state).find(
        (c) => c.label === label && c.type !== 'keyword',
      );
      return found && (found.apply ?? found.label);
    };
    expect(await accept('SELECT * FROM ord', 'order')).toBe('"order"');
    expect(await accept('SELECT * FROM s2.', 'table')).toBe('"table"');
    expect(await accept('SELECT "order".', 'group')).toBe('"group"');
    expect(await accept('SELECT "order".', 'a"b')).toBe('"a""b"');
    expect(await accept('SELECT "order".', 'id')).toBe('id');
  });

  it('is read-only on request, and stays reachable by keyboard', async () => {
    host.readOnly.set(true);
    await fixture.whenStable();
    expect(content().getAttribute('contenteditable')).toBe('false');
    expect(content().tabIndex).toBe(0);
    host.readOnly.set(false);
    await fixture.whenStable();
    expect(content().getAttribute('contenteditable')).toBe('true');
  });

  it('has an accessible name and a placeholder', async () => {
    host.value.set('');
    host.label.set('Query');
    host.placeholder.set('SELECT …');
    await fixture.whenStable();
    expect(content().getAttribute('aria-label')).toBe('Query');
    expect(content().textContent).toContain('SELECT …');
  });

  it('takes extensions, whose keys win', async () => {
    let own = 0;
    host.extensions.set(keymap.of([{ key: 'Mod-Enter', run: () => !!++own }]));
    await fixture.whenStable();
    press('Enter', { ctrlKey: true });
    expect(own).toBe(1);
    expect(host.runs).toEqual([]);
  });

  it('destroys CodeMirror with the directive', () => {
    const destroy = vi.spyOn(view, 'destroy');
    fixture.destroy();
    expect(destroy).toHaveBeenCalledOnce();
  });

  it('accepts boolean attribute shorthand for readOnly', async () => {
    @Component({
      imports: [DkEditor],
      template: `
        <div dkEditor #on="dkEditor" readOnly></div>
        <div dkEditor #off="dkEditor" readOnly="false"></div>
      `,
    })
    class BoolHost {
      readonly on = viewChild.required<DkEditor>('on');
      readonly off = viewChild.required<DkEditor>('off');
    }
    const boolFixture = TestBed.createComponent(BoolHost);
    await boolFixture.whenStable();
    expect(boolFixture.componentInstance.on().readOnly()).toBe(true);
    expect(boolFixture.componentInstance.off().readOnly()).toBe(false);
  });
});
