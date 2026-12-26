import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { sql, sqlResource } from 'ngx-duckkit';
import { sqlRunner } from 'ngx-duckkit-sql-editor';
import {
  DuckDBTestingController,
  provideDuckDBStub,
} from 'ngx-duckkit/testing';
import { SqlEditor } from './sql-editor';

/** A page of an app: the editor, and a query of the page. */
@Component({
  imports: [SqlEditor],
  template: `
    <dk-sql-editor
      [(value)]="text"
      [error]="runner.error()"
      (run)="runner.run($event)"
    />
    <output>{{ count.value()?.[0]?.n }}</output>
  `,
})
class Page {
  readonly text = signal('SELECT 1');
  readonly runner = sqlRunner();
  readonly count = sqlResource<{ n: number }>(
    sql`SELECT count(*) AS n FROM ducks`,
  );
}

describe('SqlEditor on a page that is tested with provideDuckDBStub()', () => {
  it('leaves the page to work, and says what its own queries need', async () => {
    TestBed.configureTestingModule({ providers: [provideDuckDBStub()] });
    const stub = TestBed.inject(DuckDBTestingController);
    const fixture = TestBed.createComponent(Page);
    const find = (selector: string): HTMLElement =>
      fixture.nativeElement.querySelector(selector);
    TestBed.tick();
    stub.expectOne('count(*)').flush([{ n: 2 }]);
    await fixture.whenStable();
    expect(find('.cm-editor').textContent).toContain('SELECT 1');
    expect(find('output').textContent).toBe('2');

    find('[data-slot=run]').click();
    await fixture.whenStable();
    expect(find('[role=alert]').textContent).toContain(
      'Use provideDuckDBTesting()',
    );
    fixture.destroy();
    stub.verify();
  });
});
