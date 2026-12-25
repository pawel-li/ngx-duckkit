import {
  Directive,
  ElementRef,
  Injector,
  afterNextRender,
  computed,
  effect,
  inject,
  input,
  model,
  output,
} from '@angular/core';
import { SchemaTreeItem, filterNodes, toItems } from './tree-items';
import { SchemaNode } from './types';

/**
 * The behavior of a schema tree, without a look: which items are on show, which one is selected,
 * and the keys of the ARIA tree pattern. Render `items()` as a flat list, each on an element
 * with {@link DkTreeItem}.
 *
 * @example
 * ```html
 * <div [dkTree]="schema.nodes()" #tree="dkTree" aria-label="Tables">
 *   @for (item of tree.items(); track item.node.id) {
 *     <div [dkTreeItem]="item">{{ item.node.name }}</div>
 *   }
 * </div>
 * ```
 */
@Directive({
  selector: '[dkTree]',
  exportAs: 'dkTree',
  host: { role: 'tree', '(keydown)': 'onKeydown($event)' },
})
export class DkTree {
  readonly nodes = input.required<readonly SchemaNode[]>({ alias: 'dkTree' });
  /** Shows only the nodes with this text in their name, and what leads to them. */
  readonly filter = input('');
  /** The id of the selected node. */
  readonly selected = model<string | undefined>(undefined);
  /**
   * The nodes someone opened (`true`) or closed (`false`), by id. For the others, databases and
   * schemas are open, tables and views closed.
   */
  readonly expansion = model<Readonly<Record<string, boolean>>>({});

  /** Enter or a double click on a node. */
  readonly activated = output<SchemaNode>();

  readonly #filtered = computed(() => filterNodes(this.nodes(), this.filter()));

  /** The items on show, from top to bottom. */
  readonly items = computed(() => {
    const { nodes, leads } = this.#filtered();
    const expansion = this.expansion();
    return toItems(
      nodes,
      ({ id, kind }) =>
        leads.has(id) ||
        (expansion[id] ?? (kind === 'database' || kind === 'schema')),
    );
  });

  /** The one item the Tab key reaches: the selected one, or the first. */
  readonly tabStop = computed(() => {
    const items = this.items();
    const selected = this.selected();
    return (items.find(({ node }) => node.id === selected) ?? items[0])?.node
      .id;
  });

  readonly #injector = inject(Injector);
  readonly #elements = new Map<string, HTMLElement>();

  select(node: SchemaNode): void {
    this.selected.set(node.id);
  }

  /**
   * Opens or closes a node. Does nothing to one with nothing under it, or that the filter keeps
   * open.
   */
  toggle(item: SchemaTreeItem, expanded = !item.expanded): void {
    if (item.expanded === undefined || item.expanded === expanded) return;
    if (this.#isKeptOpen(item)) return;
    this.expansion.update((all) => ({ ...all, [item.node.id]: expanded }));
  }

  /** Whether a match of the filter is under it. */
  #isKeptOpen({ node }: SchemaTreeItem): boolean {
    return this.#filtered().leads.has(node.id);
  }

  /** @internal */
  register(id: string, element: HTMLElement): () => void {
    this.#elements.set(id, element);
    return () => {
      if (this.#elements.get(id) === element) this.#elements.delete(id);
    };
  }

  protected onKeydown(event: KeyboardEvent): void {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const items = this.items();
    const index = items.findIndex(
      ({ node }) => this.#elements.get(node.id) === event.target,
    );
    // The key is for something inside an item, such as a button.
    if (index < 0) return;
    const item = items[index];

    switch (keyFor(event)) {
      case 'ArrowDown':
        this.#focus(items[index + 1]);
        break;
      case 'ArrowUp':
        this.#focus(items[index - 1]);
        break;
      case 'Home':
        this.#focus(items[0]);
        break;
      case 'End':
        this.#focus(items.at(-1));
        break;
      case 'ArrowRight':
        if (item.expanded) this.#focus(items[index + 1]);
        else this.toggle(item, true);
        break;
      case 'ArrowLeft':
        if (item.expanded && !this.#isKeptOpen(item)) this.toggle(item, false);
        else this.#focus(item.parent);
        break;
      case ' ':
        this.toggle(item);
        break;
      case 'Enter':
        this.activated.emit(item.node);
        break;
      default:
        return;
    }
    event.preventDefault();
  }

  #focus(item: SchemaTreeItem | undefined): void {
    if (!item) return;
    this.select(item.node);
    const focus = () => this.#elements.get(item.node.id)?.focus();
    if (this.#elements.has(item.node.id)) focus();
    // A quick second key can get here before the item that the first one opened is on the page.
    else afterNextRender(focus, { injector: this.#injector });
  }
}

/** An item of a {@link DkTree}: its role and state, and what a click does. */
@Directive({
  selector: '[dkTreeItem]',
  host: {
    role: 'treeitem',
    '[attr.aria-level]': 'item().level',
    '[attr.aria-posinset]': 'item().position',
    '[attr.aria-setsize]': 'item().siblings',
    '[attr.aria-expanded]': 'item().expanded',
    '[attr.aria-selected]': 'tree.selected() === item().node.id',
    '[attr.data-kind]': 'item().node.kind',
    '[tabindex]': 'tree.tabStop() === item().node.id ? 0 : -1',
    '(click)': 'onClick($event)',
    '(dblclick)': 'tree.activated.emit(item().node)',
  },
})
export class DkTreeItem {
  readonly item = input.required<SchemaTreeItem>({ alias: 'dkTreeItem' });
  protected readonly tree = inject(DkTree);

  constructor() {
    const element = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
    const id = computed(() => this.item().node.id);
    effect((onCleanup) => onCleanup(this.tree.register(id(), element)));
  }

  protected onClick(event: MouseEvent): void {
    this.tree.select(this.item().node);
    // The second click of a double click would undo the first.
    if (event.detail < 2) this.tree.toggle(this.item());
  }
}

/** The key, with the arrows for in and out swapped in text that goes from right to left. */
function keyFor({ key, target }: KeyboardEvent): string {
  if (key !== 'ArrowLeft' && key !== 'ArrowRight') return key;
  if (getComputedStyle(target as Element).direction !== 'rtl') return key;
  return key === 'ArrowLeft' ? 'ArrowRight' : 'ArrowLeft';
}
