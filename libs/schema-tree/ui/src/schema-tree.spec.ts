import { Component, LOCALE_ID, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import axe from 'axe-core';
import { SchemaNode, toSchemaTree } from 'ngx-duckkit-schema-tree';
import {
  DkSchemaTreeActions,
  SchemaTree,
  provideSchemaTreeLabels,
} from './schema-tree';

const row = (table: string, column: string) => ({
  database: 'memory',
  schema: 'main',
  table,
  kind: 'table' as const,
  row_count: 1200,
  column,
  data_type: 'INTEGER',
  nullable: true,
});

@Component({
  imports: [SchemaTree, DkSchemaTreeActions],
  template: `
    <dk-schema-tree
      filterable
      class="text-lg"
      [skipSingle]="skipSingle()"
      [nodes]="nodes()"
      [(selected)]="selected"
      [(expansion)]="expansion"
      (activated)="activated.push($event.name)"
    >
      <button *dkSchemaTreeActions="let node" (click)="act(node)">Go</button>
      Drop a file first.
    </dk-schema-tree>
  `,
})
class Host {
  readonly nodes = signal<readonly SchemaNode[]>(
    toSchemaTree([
      row('orders', 'id'),
      row('orders', 'amount'),
      row('users', 'name'),
    ]),
  );
  readonly skipSingle = signal(false);
  readonly selected = signal<string | undefined>(undefined);
  readonly expansion = signal<Readonly<Record<string, boolean>>>({});
  readonly activated: string[] = [];
  readonly acted: string[] = [];
  act(node: SchemaNode) {
    this.acted.push(node.name);
  }
}

/** jsdom does not draw, so the contrast of colors is checked in e2e. */
const NO_COLORS = { rules: { 'color-contrast': { enabled: false } } };

describe('SchemaTree', () => {
  let fixture: ComponentFixture<Host>;
  let host: Host;
  beforeEach(async () => {
    fixture = TestBed.createComponent(Host);
    host = fixture.componentInstance;
    document.body.append(fixture.nativeElement);
    await fixture.whenStable();
  });
  afterEach(() => fixture.nativeElement.remove());

  const items = () =>
    [
      ...fixture.nativeElement.querySelectorAll('[role=treeitem]'),
    ] as HTMLElement[];
  const nameOf = (element: Element | null) =>
    element?.querySelector('[data-slot=name]')?.textContent?.trim();
  const names = () => items().map(nameOf);
  const item = (name: string) =>
    items().find((element) => nameOf(element) === name) as HTMLElement;
  const press = async (key: string) => {
    document.activeElement?.dispatchEvent(
      new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }),
    );
    await fixture.whenStable();
    return nameOf(document.activeElement);
  };

  it('opens databases and schemas, not tables', () => {
    expect(names()).toEqual(['memory', 'main', 'orders', 'users']);
    expect(item('orders').getAttribute('aria-expanded')).toBe('false');
  });

  it('opens a table on click and closes it on the next, telling the app', async () => {
    item('orders').click();
    await fixture.whenStable();
    expect(names()).toEqual([
      'memory',
      'main',
      'orders',
      'id',
      'amount',
      'users',
    ]);
    expect(host.selected()).toBe(host.nodes()[0].children[0].children[0].id);
    expect(Object.values(host.expansion())).toEqual([true]);

    item('orders').click();
    await fixture.whenStable();
    expect(names()).not.toContain('id');
  });

  it('describes each item to assistive technology', async () => {
    item('orders').click();
    await fixture.whenStable();
    const amount = item('amount');
    expect(amount.getAttribute('aria-level')).toBe('4');
    expect(amount.getAttribute('aria-posinset')).toBe('2');
    expect(amount.getAttribute('aria-setsize')).toBe('2');
    expect(amount.hasAttribute('aria-expanded')).toBe(false);
    expect(item('orders').getAttribute('aria-selected')).toBe('true');
  });

  it('moves with the arrow keys, as the ARIA tree pattern says', async () => {
    items()[0].focus();
    expect(await press('ArrowDown')).toBe('main');
    expect(await press('ArrowDown')).toBe('orders');
    expect(await press('ArrowRight')).toBe('orders'); // opens
    expect(await press('ArrowRight')).toBe('id'); // enters
    expect(await press('ArrowRight')).toBe('id'); // nothing under it
    expect(await press('ArrowLeft')).toBe('orders'); // back to the parent
    expect(await press('ArrowLeft')).toBe('orders'); // closes
    expect(names()).not.toContain('id');
    expect(await press('End')).toBe('users');
    expect(await press('ArrowDown')).toBe('users');
    expect(await press('Home')).toBe('memory');
    expect(await press('ArrowUp')).toBe('memory');
    await press(' ');
    expect(names()).toEqual(['memory']);
  });

  it('opens to the left, and closes to the right, in text from right to left', async () => {
    const style = document.createElement('style');
    // jsdom does not know that `dir` sets it.
    style.textContent = '* { direction: rtl }';
    document.head.append(style);
    try {
      items()[0].focus();
      await press('ArrowDown');
      expect(await press('ArrowDown')).toBe('orders');
      expect(await press('ArrowLeft')).toBe('orders'); // opens
      expect(await press('ArrowLeft')).toBe('id'); // enters
      expect(await press('ArrowRight')).toBe('orders'); // back to the parent
      expect(await press('ArrowRight')).toBe('orders'); // closes
      expect(names()).not.toContain('id');
    } finally {
      style.remove();
    }
  });

  it('follows keys that come faster than the page renders', async () => {
    item('orders').focus();
    const key = () =>
      item('orders').dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }),
      );
    key();
    key();
    await fixture.whenStable();
    expect(nameOf(document.activeElement)).toBe('id');
  });

  it('keeps one item in the tab order: the selected one, or the first', async () => {
    const stops = () =>
      items()
        .filter((i) => i.tabIndex === 0)
        .map(nameOf);
    expect(stops()).toEqual(['memory']);
    item('users').click();
    await fixture.whenStable();
    expect(stops()).toEqual(['users']);
    host.nodes.set(toSchemaTree([row('orders', 'id')]));
    await fixture.whenStable();
    expect(stops()).toEqual(['memory']);
  });

  it('activates on Enter and on a double click', async () => {
    item('users').focus();
    await press('Enter');
    item('orders').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    expect(host.activated).toEqual(['users', 'orders']);
  });

  it('keeps clicks and keys on an action away from the row', async () => {
    const button = item('orders').querySelector('button') as HTMLElement;
    button.click();
    button.focus();
    button.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
    );
    await fixture.whenStable();
    expect(host.acted).toEqual(['orders']);
    expect(host.activated).toEqual([]);
    expect(names()).not.toContain('id');
  });

  it('filters, opens the way to a match, and says when there is none', async () => {
    const filter = fixture.nativeElement.querySelector(
      'input',
    ) as HTMLInputElement;
    const type = async (text: string) => {
      filter.value = text;
      filter.dispatchEvent(new Event('input'));
      await fixture.whenStable();
    };
    await type('amou');
    expect(names()).toEqual(['memory', 'main', 'orders', 'amount']);
    await type('zzz');
    expect(fixture.nativeElement.textContent).toContain(
      'Nothing matches “zzz”',
    );
    await type('');
    expect(names()).toEqual(['memory', 'main', 'orders', 'users']);
    await type('   ');
    expect(names()).toEqual(['memory', 'main', 'orders', 'users']);
    expect(fixture.nativeElement.textContent).not.toContain('Nothing matches');
  });

  it('keeps the way to a match open, and leaves what someone opened as it was', async () => {
    const filter = fixture.nativeElement.querySelector('input');
    const type = async (value: string) => {
      filter.value = value;
      filter.dispatchEvent(new Event('input'));
      await fixture.whenStable();
    };
    await type('amount');
    item('main').click();
    await fixture.whenStable();
    expect(names()).toEqual(['memory', 'main', 'orders', 'amount']);

    // It cannot close, so the key goes on to the parent.
    item('orders').focus();
    await press('ArrowLeft');
    expect(nameOf(document.activeElement)).toBe('main');

    await type('');
    expect(names()).toEqual(['memory', 'main', 'orders', 'users']);
  });

  it('shows its content when there are no tables', async () => {
    expect(fixture.nativeElement.textContent).not.toContain('Drop a file');
    host.nodes.set([]);
    await fixture.whenStable();
    expect(fixture.nativeElement.textContent).toContain('Drop a file first.');
  });

  it('shows its content instead of Nothing matches when filter is whitespace only', async () => {
    host.nodes.set([]);
    const filter = fixture.nativeElement.querySelector(
      'input',
    ) as HTMLInputElement;
    filter.value = '   ';
    filter.dispatchEvent(new Event('input'));
    await fixture.whenStable();
    expect(fixture.nativeElement.textContent).toContain('Drop a file first.');
    expect(fixture.nativeElement.textContent).not.toContain('Nothing matches');
  });

  it('leaves out a single database and schema on request', async () => {
    host.skipSingle.set(true);
    await fixture.whenStable();
    expect(names()).toEqual(['orders', 'users']);
    expect(item('orders').getAttribute('aria-level')).toBe('1');
  });

  it('keeps both databases when skipSingle is enabled with multiple databases', async () => {
    host.nodes.set(
      toSchemaTree([
        row('orders', 'id'),
        { ...row('events', 'id'), database: 'archive' },
      ]),
    );
    host.skipSingle.set(true);
    await fixture.whenStable();
    expect(names()).toEqual([
      'memory',
      'main',
      'orders',
      'archive',
      'main',
      'events',
    ]);
  });

  it('updates aria-selected and roving tabindex when selected changes from outside', async () => {
    const usersId = host.nodes()[0].children[0].children[1].id;
    host.selected.set(usersId);
    await fixture.whenStable();
    expect(item('users').getAttribute('aria-selected')).toBe('true');
    expect(item('users').tabIndex).toBe(0);
    expect(item('memory').tabIndex).toBe(-1);
  });

  it('takes classes that win over its own', () => {
    const root = fixture.nativeElement.querySelector('dk-schema-tree');
    expect(root.classList).toContain('text-lg');
    expect(root.classList).not.toContain('text-sm');
  });
});

describe('SchemaTree with labels', () => {
  const NODES = toSchemaTree([row('orders', 'id'), row('users', 'name')]);

  async function show(nodes = NODES, ...providers: unknown[]) {
    TestBed.configureTestingModule({ providers });
    const fixture = TestBed.createComponent(SchemaTree);
    fixture.componentRef.setInput('nodes', nodes);
    fixture.componentRef.setInput('filterable', true);
    document.body.append(fixture.nativeElement);
    await fixture.whenStable();
    const find = (selector: string): HTMLElement =>
      fixture.nativeElement.querySelector(selector);
    const filter = async (text: string) => {
      const field = find('input') as HTMLInputElement;
      field.value = text;
      field.dispatchEvent(new Event('input'));
      await fixture.whenStable();
    };
    return { fixture, find, filter };
  }
  afterEach(() => document.body.replaceChildren());

  it('speaks English without them, with the numbers of LOCALE_ID', async () => {
    const { find } = await show(NODES, {
      provide: LOCALE_ID,
      useValue: 'de_DE',
    });
    expect(find('[role=tree]').ariaLabel).toBe('Tables');
    expect(find('input').ariaLabel).toBe('Filter tables and columns');
    expect(find('[data-slot=detail]').textContent).toBe('1.200');
  });

  it('has one for every word, and follows the language of the app', async () => {
    const polish = signal(true);
    const { fixture, find, filter } = await show(
      NODES,
      provideSchemaTreeLabels(() =>
        polish()
          ? {
              label: 'Tabele',
              filter: 'Szukaj',
              noMatch: (text) => `Brak: ${text}`,
              empty: 'Pusto',
              rowCount: (count, text) => `${text} (${count})`,
            }
          : {},
      ),
    );
    expect(find('[role=tree]').ariaLabel).toBe('Tabele');
    expect(find('input').ariaLabel).toBe('Szukaj');
    expect(find('input').getAttribute('placeholder')).toBe('Szukaj');
    expect(find('[data-slot=detail]').textContent).toBe('1,200 (1200)');
    await filter('zzz');
    expect(find('[data-slot=empty]').textContent.trim()).toBe('Brak: zzz');
    fixture.componentRef.setInput('nodes', []);
    await filter('');
    expect(find('[data-slot=empty]').textContent.trim()).toBe('Pusto');

    polish.set(false);
    await fixture.whenStable();
    expect(find('[data-slot=empty]').textContent.trim()).toBe('No tables yet.');
    fixture.componentRef.setInput('label', 'Mine');
    await fixture.whenStable();
    expect(find('[role=tree]').ariaLabel).toBe('Mine');
  });

  it('tells a screen reader that the filter finds nothing', async () => {
    const { find, filter } = await show();
    // It has to be there before its text is.
    const region = find('[aria-live=polite]');
    await filter('zzz');
    expect(region.textContent).toContain('Nothing matches “zzz”.');
  });

  it('has no accessibility problems axe can find', async () => {
    const { fixture, find, filter } = await show();
    const problems = async () =>
      (await axe.run(fixture.nativeElement, NO_COLORS)).violations.map(
        ({ id }) => id,
      );
    find('[data-kind=table]').click();
    await fixture.whenStable();
    expect(find('[data-kind=column]')).not.toBeNull();
    expect(await problems()).toEqual([]);
    await filter('zzz');
    expect(await problems()).toEqual([]);
  });

  it('takes classes for its parts, which win over its own', async () => {
    const { fixture, find } = await show();
    fixture.componentRef.setInput('classes', { item: 'h-9' });
    await fixture.whenStable();
    expect(find('[data-slot=item]').classList).toContain('h-9');
    expect(find('[data-slot=item]').classList).not.toContain('h-7');
  });

  it('exposes filter as a two-way model', async () => {
    const { fixture, find, filter } = await show();
    const observed: string[] = [];
    fixture.componentInstance.filter.subscribe((value) => observed.push(value));
    fixture.componentRef.setInput('filter', 'ord');
    await fixture.whenStable();
    expect((find('input') as HTMLInputElement).value).toBe('ord');
    expect(fixture.nativeElement.textContent).toContain('orders');
    expect(fixture.nativeElement.textContent).not.toContain('users');

    await filter('user');
    expect(fixture.componentInstance.filter()).toBe('user');
    expect(observed.at(-1)).toBe('user');
    expect(fixture.nativeElement.textContent).toContain('users');
    expect(fixture.nativeElement.textContent).not.toContain('orders');
  });
});
