import { NgTemplateOutlet } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  Directive,
  InjectionToken,
  Injector,
  LOCALE_ID,
  Provider,
  Signal,
  TemplateRef,
  booleanAttribute,
  computed,
  contentChild,
  inject,
  input,
  model,
  output,
  runInInjectionContext,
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

/** The words of the component. */
export interface SchemaTreeLabels {
  /** The name of the tree for screen readers. The `label` input wins over it. */
  readonly label: string;
  /** In the empty filter field, and its name for screen readers. */
  readonly filter: string;
  /** When the filter finds nothing. */
  readonly noMatch: (filter: string) => string;
  /** When there are no tables. Content of the component wins over it. */
  readonly empty: string;
  /**
   * How many rows a table has: as a number, and as text, written for Angular's `LOCALE_ID`. In
   * English it is the text alone.
   */
  readonly rowCount: (count: number, text: string) => string;
}

/**
 * Gives `<dk-schema-tree>` words in another language. Labels that you leave out stay English. A function can
 * read signals and use `inject()`: the text on the page follows the signals.
 *
 * @example
 * ```ts
 * provideSchemaTreeLabels(() => (inject(Language).current() === 'pl' ? POLISH : {}));
 * ```
 */
export function provideSchemaTreeLabels(
  labels: Partial<SchemaTreeLabels> | (() => Partial<SchemaTreeLabels>),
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
        #filterInput
        type="search"
        data-slot="filter"
        [placeholder]="labels().filter"
        [attr.aria-label]="labels().filter"
        [class]="part('filter')"
        [value]="filter()"
        (input)="filter.set(filterInput.value)"
      />
    }
    <div
      [dkTree]="shown()"
      #tree="dkTree"
      class="min-h-0 flex-1 overflow-auto"
      [attr.aria-label]="label() ?? labels().label"
      [filter]="filter()"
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
            [class]="item.expanded ? 'rotate-90' : 'rtl:rotate-180'"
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
          @if (detail(item.node); as detail) {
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
    <!-- Always there, or a screen reader would not say what comes into it. -->
    <div class="contents" aria-live="polite">
      @if (tree.items().length === 0) {
        <div data-slot="empty" [class]="part('empty')">
          @if (filter().trim(); as query) {
            {{ labels().noMatch(query) }}
          } @else {
            <ng-content>{{ labels().empty }}</ng-content>
          }
        </div>
      }
    </div>
  `,
  host: { 'data-slot': 'schema-tree', '[class]': 'root()' },
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class SchemaTree {
  readonly nodes = input.required<readonly SchemaNode[]>();
  readonly selected = model<string | undefined>(undefined);
  readonly expansion = model<Readonly<Record<string, boolean>>>({});
  /** The filter query text when `filterable` is enabled. */
  readonly filter = model('');
  /** Shows a field that filters the tree. */
  readonly filterable = input(false, { transform: booleanAttribute });
  /** Leaves out the database and the schema when there is only one. */
  readonly skipSingle = input(false, { transform: booleanAttribute });
  /** The name for screen readers, in place of the one in the labels. */
  readonly label = input<string>();
  /** Classes for the component itself. They win over the ones here. */
  readonly userClass = input('', { alias: 'class' });
  /** Classes for its parts, which win over the ones here. */
  readonly classes = input<Partial<Record<SchemaTreePart, string>>>({});

  /** Enter or a double click on a node. */
  readonly activated = output<SchemaNode>();

  readonly #locale = inject(LOCALE_ID).replaceAll('_', '-');
  protected readonly labels = inject(LABELS);
  protected readonly actions = contentChild(DkSchemaTreeActions);
  protected readonly shown = computed(() =>
    this.skipSingle() ? skipSingleParents(this.nodes()) : this.nodes(),
  );
  protected readonly root = computed(() =>
    twMerge('flex min-h-0 flex-col text-sm text-foreground', this.userClass()),
  );
  protected readonly ICONS = ICONS;

  protected detail({ dataType, rowCount }: SchemaNode): string | undefined {
    if (dataType !== undefined || rowCount === undefined) return dataType;
    return this.labels().rowCount(
      rowCount,
      rowCount.toLocaleString(this.#locale),
    );
  }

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

const ENGLISH: SchemaTreeLabels = {
  label: 'Tables',
  filter: 'Filter tables and columns',
  noMatch: (filter) => `Nothing matches “${filter}”.`,
  empty: 'No tables yet.',
  rowCount: (_, text) => text,
};

const LABELS = new InjectionToken<Signal<SchemaTreeLabels>>(
  'SchemaTreeLabels',
  {
    factory: () => signal(ENGLISH),
  },
);

/** 16 × 16 outlines, drawn as strokes. */
const ICONS: Record<SchemaNodeKind, string> = {
  database:
    'M2.5 4c0-1.1 2.5-2 5.5-2s5.5.9 5.5 2-2.5 2-5.5 2-5.5-.9-5.5-2Zm0 0v8c0 1.1 2.5 2 5.5 2s5.5-.9 5.5-2V4m-11 4c0 1.1 2.5 2 5.5 2s5.5-.9 5.5-2',
  schema: 'M1.5 4.5v8h13v-7h-6l-1.5-2h-5.5z',
  table: 'M2 3h12v10H2zM2 6.5h12M2 9.75h12M6.5 6.5V13',
  view: 'M1.5 8S4 3.5 8 3.5 14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8Zm4.5 0a2 2 0 1 0 4 0 2 2 0 0 0-4 0Z',
  column: 'M5.5 2.5h5v11h-5z',
};
