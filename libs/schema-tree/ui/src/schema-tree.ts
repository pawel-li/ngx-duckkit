import { NgTemplateOutlet } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  Directive,
  TemplateRef,
  booleanAttribute,
  computed,
  contentChild,
  inject,
  input,
  model,
  output,
  signal,
} from '@angular/core';
import {
  DkTree,
  DkTreeItem,
  SchemaNode,
  SchemaNodeKind,
  skipSingleParents,
} from 'ngx-duckkit-schema-tree';
import { twMerge } from 'tailwind-merge';

/** The parts of the component that `classes` can restyle. */
export type SchemaTreePart =
  | 'filter'
  | 'item'
  | 'icon'
  | 'name'
  | 'detail'
  | 'actions'
  | 'empty';

/**
 * Buttons at the end of each row, shown when it is hovered, focused or selected.
 *
 * @example
 * ```html
 * <dk-schema-tree [nodes]="schema.nodes()">
 *   <button *dkSchemaTreeActions="let node" (click)="drop(node)">Drop</button>
 * </dk-schema-tree>
 * ```
 */
@Directive({ selector: '[dkSchemaTreeActions]' })
export class DkSchemaTreeActions {
  readonly template =
    inject<TemplateRef<{ $implicit: SchemaNode }>>(TemplateRef);

  /** Gives `node` in the template its type. */
  static ngTemplateContextGuard(
    directive: DkSchemaTreeActions,
    context: unknown,
  ): context is { $implicit: SchemaNode } {
    return !!directive && !!context;
  }
}

/**
 * A tree of databases, schemas, tables and columns. Content shows when there are no tables.
 *
 * Restyle it with your theme's colors, with `class` and `classes`, or by copying this file into
 * your app: `ng generate ngx-duckkit:copy schema-tree`.
 */
@Component({
  selector: 'dk-schema-tree',
  imports: [DkTree, DkTreeItem, NgTemplateOutlet],
  template: `
    @if (filterable()) {
      <input
        #filter
        type="search"
        data-slot="filter"
        placeholder="Filter tables and columns"
        aria-label="Filter tables and columns"
        [class]="part('filter')"
        [value]="filterText()"
        (input)="filterText.set(filter.value)"
      />
    }
    <div
      [dkTree]="shown()"
      #tree="dkTree"
      class="min-h-0 flex-1 overflow-auto"
      [attr.aria-label]="label()"
      [filter]="filterText()"
      [(selected)]="selected"
      [(expansion)]="expansion"
      (activated)="activated.emit($event)"
    >
      @for (item of tree.items(); track item.node.id) {
        <div
          [dkTreeItem]="item"
          data-slot="item"
          [class]="part('item')"
          [style.padding-inline-start.rem]="item.level * 0.875 - 0.5"
        >
          <svg
            class="size-3 shrink-0 text-muted-foreground transition-transform"
            [class.rotate-90]="item.expanded"
            [class.invisible]="item.expanded === undefined"
            viewBox="0 0 12 12"
            fill="none"
            stroke="currentColor"
            stroke-width="1.5"
            aria-hidden="true"
          >
            <path d="m4.5 2.5 3.5 3.5-3.5 3.5" />
          </svg>
          <svg
            data-slot="icon"
            [attr.class]="part('icon')"
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            stroke-width="1.25"
            aria-hidden="true"
          >
            <path [attr.d]="ICONS[item.node.kind]" />
          </svg>
          <span data-slot="name" [class]="part('name')">
            {{ item.node.name }}
          </span>
          @if (
            item.node.dataType ?? item.node.rowCount?.toLocaleString();
            as detail
          ) {
            <span data-slot="detail" [class]="part('detail')">{{
              detail
            }}</span>
          }
          @if (actions(); as actions) {
            <!-- A click on an action is not a click on the row. -->
            <span
              data-slot="actions"
              role="presentation"
              [class]="part('actions')"
              (click)="$event.stopPropagation()"
              (dblclick)="$event.stopPropagation()"
              (keydown)="$event.stopPropagation()"
            >
              <ng-container
                [ngTemplateOutlet]="actions.template"
                [ngTemplateOutletContext]="{ $implicit: item.node }"
              />
            </span>
          }
        </div>
      }
    </div>
    @if (tree.items().length === 0) {
      <div data-slot="empty" [class]="part('empty')">
        @if (filterText().trim(); as query) {
          Nothing matches “{{ query }}”.
        } @else {
          <ng-content>No tables yet.</ng-content>
        }
      </div>
    }
  `,
  host: { 'data-slot': 'schema-tree', '[class]': 'root()' },
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class SchemaTree {
  readonly nodes = input.required<readonly SchemaNode[]>();
  readonly selected = model<string | undefined>(undefined);
  readonly expansion = model<Readonly<Record<string, boolean>>>({});
  /** Shows a field that filters the tree. */
  readonly filterable = input(false, { transform: booleanAttribute });
  /** Leaves out the database and the schema when there is only one. */
  readonly skipSingle = input(false, { transform: booleanAttribute });
  readonly label = input('Tables');
  /** Classes for the component itself. They win over the ones here. */
  readonly userClass = input('', { alias: 'class' });
  /** Classes for its parts, which win over the ones here. */
  readonly classes = input<Partial<Record<SchemaTreePart, string>>>({});

  /** Enter or a double click on a node. */
  readonly activated = output<SchemaNode>();

  protected readonly actions = contentChild(DkSchemaTreeActions);
  protected readonly filterText = signal('');
  protected readonly shown = computed(() =>
    this.skipSingle() ? skipSingleParents(this.nodes()) : this.nodes(),
  );
  protected readonly root = computed(() =>
    twMerge('flex min-h-0 flex-col text-sm text-foreground', this.userClass()),
  );
  protected readonly ICONS = ICONS;

  protected part(part: SchemaTreePart): string {
    return twMerge(STYLES[part], this.classes()[part]);
  }
}

const STYLES: Record<SchemaTreePart, string> = {
  filter:
    'mb-2 w-full rounded-md border border-input bg-background px-2 py-1 text-sm text-foreground placeholder:text-muted-foreground focus-visible:outline-2 focus-visible:outline-ring',
  item: 'group flex h-7 cursor-default items-center gap-1.5 rounded-md pe-1 select-none hover:bg-accent/60 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring aria-selected:bg-accent aria-selected:text-accent-foreground',
  icon: 'size-4 shrink-0 text-muted-foreground group-data-[kind=database]:text-syntax-string group-data-[kind=schema]:text-syntax-number group-data-[kind=table]:text-syntax-keyword group-data-[kind=view]:text-syntax-type',
  name: 'truncate',
  detail: 'ms-auto shrink-0 ps-2 font-mono text-xs text-muted-foreground',
  actions:
    'hidden shrink-0 items-center gap-0.5 group-focus-within:flex group-hover:flex group-aria-selected:flex',
  empty: 'px-2 py-3 text-muted-foreground',
};

/** 16 × 16 outlines, drawn as strokes. */
const ICONS: Record<SchemaNodeKind, string> = {
  database:
    'M2.5 4c0-1.1 2.5-2 5.5-2s5.5.9 5.5 2-2.5 2-5.5 2-5.5-.9-5.5-2Zm0 0v8c0 1.1 2.5 2 5.5 2s5.5-.9 5.5-2V4m-11 4c0 1.1 2.5 2 5.5 2s5.5-.9 5.5-2',
  schema: 'M1.5 4.5v8h13v-7h-6l-1.5-2h-5.5z',
  table: 'M2 3h12v10H2zM2 6.5h12M2 9.75h12M6.5 6.5V13',
  view: 'M1.5 8S4 3.5 8 3.5 14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8Zm4.5 0a2 2 0 1 0 4 0 2 2 0 0 0-4 0Z',
  column: 'M5.5 2.5h5v11h-5z',
};
