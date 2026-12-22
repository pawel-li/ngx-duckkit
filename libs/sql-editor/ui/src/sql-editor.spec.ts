import { Component, inject, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { diagnosticCount, forEachDiagnostic } from '@codemirror/lint';
import { EditorView } from '@codemirror/view';
import { nodeDuckDB, startBlockingDuckDB } from '@ngx-duckkit/testing';
import { DuckDB, provideDuckDB, sql } from 'ngx-duckkit';
import { sqlRunner } from 'ngx-duckkit-sql-editor';
import { SqlEditor } from './sql-editor';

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
    find('[data-slot=run]').click();
    fixture.detectChanges();
    expect(find<HTMLButtonElement>('[data-slot=run]').disabled).toBe(true);
    await fixture.whenStable();
    expect(find<HTMLButtonElement>('[data-slot=run]').disabled).toBe(false);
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
