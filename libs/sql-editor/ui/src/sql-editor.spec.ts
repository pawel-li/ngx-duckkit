import { Component, inject, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { diagnosticCount, forEachDiagnostic } from '@codemirror/lint';
import { EditorView } from '@codemirror/view';
import axe from 'axe-core';
import { nodeDuckDB, startBlockingDuckDB } from '@ngx-duckkit/testing';
import { DuckDB, provideDuckDB, sql } from 'ngx-duckkit';
import { sqlRunner } from 'ngx-duckkit-sql-editor';
import { SqlEditor, provideSqlEditorLabels } from './sql-editor';

/** The editor connected to `sqlResource()`, as an app does it. */
@Component({
  imports: [SqlEditor],
  template: `
    <dk-sql-editor
      class="rounded-none"
      [classes]="{ run: 'bg-red-500' }"
      [(value)]="text"
      [error]="runner.error()"
      [running]="runner.rows.isLoading()"
      (run)="runner.run($event)"
    >
      <span id="mine">Mine</span>
    </dk-sql-editor>
    <output>{{ runner.rows.hasValue() ? names() : '' }}</output>
  `,
})
class Host {
  readonly text = signal('SELECT name FROM ducks ORDER BY name');
  readonly limit = signal(10);
  readonly runner = sqlRunner({ limit: this.limit });
  readonly duckdb = inject(DuckDB);
  names() {
    return this.runner.rows
      .value()
      ?.map((row) => row['name'])
      .join();
  }
}

/** jsdom does not draw, so the contrast of colors is checked in e2e. */
const NO_COLORS = { rules: { 'color-contrast': { enabled: false } } };

describe('SqlEditor with sqlRunner()', () => {
  let blocking: Awaited<ReturnType<typeof startBlockingDuckDB>>;
  beforeAll(async () => {
    blocking = await startBlockingDuckDB();
  });

  let fixture: ComponentFixture<Host>;
  let host: Host;
  beforeEach(async () => {
    const { db } = nodeDuckDB(blocking);
    TestBed.configureTestingModule({
      providers: [
        provideDuckDB({
          instantiate: async () => db,
          init: ({ connection }) =>
            connection.query(
              `CREATE OR REPLACE TABLE ducks AS FROM (VALUES ('Teal'), ('Mallard')) t(name)`,
            ),
        }),
      ],
    });
    fixture = TestBed.createComponent(Host);
    host = fixture.componentInstance;
    await fixture.whenStable();
  });

  const find = <T extends HTMLElement>(selector: string) =>
    fixture.nativeElement.querySelector(selector) as T;
  const view = () => EditorView.findFromDOM(find('.cm-editor')) as EditorView;
  const run = async () => {
    find('[data-slot=run]').click();
    await fixture.whenStable();
  };

  it('runs nothing by itself', () => {
    expect(host.runner.rows.status()).toBe('idle');
    expect(find('output').textContent).toBe('');
  });

  it('shows rows after Run', async () => {
    await run();
    expect(find('output').textContent).toBe('Mallard,Teal');
  });

  it('runs what was typed, not what was there', async () => {
    const { length } = view().state.doc;
    view().dispatch({
      changes: { from: 0, to: length, insert: "SELECT 'Eider' AS name" },
    });
    await run();
    expect(find('output').textContent).toBe('Eider');
    expect(host.text()).toBe("SELECT 'Eider' AS name");
  });

  it('says why a query failed and marks the place, until one works', async () => {
    host.text.set('SELECT nam FROM ducks');
    await fixture.whenStable();
    await run();
    expect(find('[role=alert]').textContent).toContain('"nam" not found');
    const marks: number[][] = [];
    forEachDiagnostic(view().state, (_, from, to) => marks.push([from, to]));
    expect(marks).toEqual([[7, 10]]);

    host.text.set('SELECT name FROM ducks ORDER BY name');
    await fixture.whenStable();
    await run();
    expect(find('[role=alert]')).toBeNull();
    expect(diagnosticCount(view().state)).toBe(0);
    expect(find('output').textContent).toBe('Mallard,Teal');
  });

  it('marks the right place when only a selection ran', async () => {
    host.text.set('SELECT 1;\nSELECT nam FROM ducks');
    await fixture.whenStable();
    view().dispatch({ selection: { anchor: 10, head: 31 } });
    await run();
    const marks: number[][] = [];
    forEachDiagnostic(view().state, (_, from, to) => marks.push([from, to]));
    expect(marks).toEqual([[17, 20]]);
  });

  it('changes the database with the statements it runs', async () => {
    host.text.set("INSERT INTO ducks VALUES ('Eider')");
    await fixture.whenStable();
    await run();
    await run();
    const [{ n }] = await host.duckdb.query<{ n: number }>(
      sql`SELECT count(*) AS n FROM ducks`,
    );
    expect(n).toBe(4);
  });

  it('cannot run twice at once', async () => {
    const button = find('[data-slot=run]');
    button.focus();
    button.click();
    fixture.detectChanges();
    expect(button.getAttribute('aria-disabled')).toBe('true');
    // A disabled button would lose it, and the keyboard its place.
    expect(document.activeElement).toBe(button);
    await fixture.whenStable();
    expect(button.getAttribute('aria-disabled')).toBeNull();
  });

  it('ignores the key while a query runs, as when it is held down', async () => {
    host.text.set("INSERT INTO ducks VALUES ('Eider')");
    await fixture.whenStable();
    for (let i = 0; i < 5; i++) {
      find('.cm-content').dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'Enter',
          ctrlKey: true,
          bubbles: true,
        }),
      );
      fixture.detectChanges();
    }
    await fixture.whenStable();
    expect(await host.duckdb.query(sql`FROM ducks`)).toHaveLength(3);
  });

  it('takes classes for itself and its parts, which win over its own', () => {
    const root = find('dk-sql-editor').classList;
    expect(root).toContain('rounded-none');
    expect(root).not.toContain('rounded-lg');
    const button = find('[data-slot=run]').classList;
    expect(button).toContain('bg-red-500');
    expect(button).not.toContain('bg-primary');
  });

  it('puts content in the toolbar', () => {
    expect(find('[data-slot=toolbar] #mine').textContent).toBe('Mine');
  });
});

describe('SqlEditor with labels', () => {
  async function show(...providers: unknown[]) {
    TestBed.configureTestingModule({ providers });
    const fixture = TestBed.createComponent(SqlEditor);
    document.body.append(fixture.nativeElement);
    await fixture.whenStable();
    const find = (selector: string): HTMLElement =>
      fixture.nativeElement.querySelector(selector);
    const view = fixture.componentInstance.editor().view() as EditorView;
    return { fixture, find, view };
  }
  afterEach(() => document.body.replaceChildren());

  it('speaks English without them', async () => {
    const { find, view } = await show();
    expect(find('[data-slot=run]').textContent.trim()).toBe('Run');
    expect(find('.cm-content').ariaLabel).toBe('SQL');
    expect(find('.cm-placeholder').textContent).toBe('SELECT …');
    expect(view.state.phrase('Completions')).toBe('Completions');
  });

  it('has one for every word, and follows the language of the app', async () => {
    const polish = signal(true);
    const { fixture, find, view } = await show(
      provideSqlEditorLabels(() =>
        polish()
          ? {
              run: 'Uruchom',
              running: 'Trwa…',
              placeholder: 'Wpisz SQL',
              label: 'Zapytanie',
              completions: 'Podpowiedzi',
              selectionDeleted: 'Usunięto zaznaczenie',
            }
          : {},
      ),
    );
    expect(find('[data-slot=run]').textContent.trim()).toBe('Uruchom');
    expect(find('.cm-content').ariaLabel).toBe('Zapytanie');
    expect(find('.cm-placeholder').textContent).toBe('Wpisz SQL');
    // What CodeMirror looks up when it opens its list, and when a selection is deleted.
    expect(view.state.phrase('Completions')).toBe('Podpowiedzi');
    expect(view.state.phrase('Selection deleted')).toBe('Usunięto zaznaczenie');
    fixture.componentRef.setInput('running', true);
    await fixture.whenStable();
    expect(find('[data-slot=run]').textContent.trim()).toBe('Trwa…');

    polish.set(false);
    await fixture.whenStable();
    expect(find('[data-slot=run]').textContent.trim()).toBe('Running…');
    expect(find('.cm-content').ariaLabel).toBe('SQL');
    expect(find('.cm-placeholder').textContent).toBe('SELECT …');
    expect(view.state.phrase('Completions')).toBe('Completions');
  });

  it('lets its inputs win, also with an empty text', async () => {
    const { fixture, find } = await show(
      provideSqlEditorLabels({ label: 'Zapytanie', placeholder: 'Wpisz SQL' }),
    );
    fixture.componentRef.setInput('label', 'Mine');
    fixture.componentRef.setInput('placeholder', '');
    await fixture.whenStable();
    expect(find('.cm-content').ariaLabel).toBe('Mine');
    expect(find('.cm-placeholder')).toBeNull();
  });

  it('lets the Tab key go, so that the keyboard can leave the editor', async () => {
    const { view } = await show();
    const tab = (shiftKey: boolean) => {
      const event = new KeyboardEvent('keydown', {
        key: 'Tab',
        keyCode: 9,
        shiftKey,
        bubbles: true,
        cancelable: true,
      });
      view.contentDOM.dispatchEvent(event);
      return event.defaultPrevented;
    };
    expect([tab(false), tab(true)]).toEqual([false, false]);
  });

  it('has no accessibility problems axe can find', async () => {
    const { fixture, find } = await show();
    fixture.componentRef.setInput('value', 'SELECT nope');
    fixture.componentRef.setInput('error', { message: 'No', position: 7 });
    await fixture.whenStable();
    // Nothing around it, as its style shows white space.
    expect(find('[role=alert]').textContent).toBe('No');
    const { violations } = await axe.run(fixture.nativeElement, NO_COLORS);
    expect(violations.map(({ id }) => id)).toEqual([]);
  });

  it('keeps a read-only editor keyboard-focusable and updates value on insert()', async () => {
    const { fixture, find } = await show();
    fixture.componentRef.setInput('readOnly', true);
    await fixture.whenStable();
    const content = find('.cm-content');
    expect(content.getAttribute('contenteditable')).toBe('false');
    expect(content.tabIndex).toBe(0);

    fixture.componentRef.setInput('readOnly', false);
    await fixture.whenStable();
    fixture.componentInstance.editor().insert('SELECT 42');
    await fixture.whenStable();
    expect(fixture.componentInstance.value()).toBe('SELECT 42');
  });

  it('forwards [extensions] alongside labels phrases and delegates insert(), focus(), submit()', async () => {
    const { fixture, view } = await show();
    const { keymap } = await import('@codemirror/view');
    const customRun = vi.fn();
    fixture.componentInstance.run.subscribe(customRun);

    const tabHandler = vi.fn(() => true);
    fixture.componentRef.setInput('extensions', [
      keymap.of([{ key: 'Tab', run: tabHandler }]),
    ]);
    await fixture.whenStable();

    expect(view.state.phrase('Completions')).toBe('Completions');
    view.contentDOM.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'Tab',
        keyCode: 9,
        bubbles: true,
        cancelable: true,
      }),
    );
    expect(tabHandler).toHaveBeenCalledTimes(1);

    fixture.componentInstance.insert('SELECT 7');
    fixture.componentInstance.focus();
    fixture.componentInstance.submit();
    await fixture.whenStable();
    expect(fixture.componentInstance.value()).toBe('SELECT 7');
    expect(customRun).toHaveBeenCalledWith({ text: 'SELECT 7', from: 0 });
  });
});
