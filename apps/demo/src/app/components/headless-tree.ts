import { Component } from '@angular/core';
import {
  DkTree,
  DkTreeItem,
  databaseSchema,
  skipSingleParents,
} from 'ngx-duckkit-schema-tree';

@Component({
  selector: 'app-headless-tree',
  imports: [DkTree, DkTreeItem],
  template: `
    <div
      [dkTree]="skipSingleParents(schema.nodes())"
      #tree="dkTree"
      class="my-tree"
      aria-label="Tables"
    >
      @for (item of tree.items(); track item.node.id) {
        <div
          [dkTreeItem]="item"
          [style.padding-left.em]="item.level"
        >
          @if (item.expanded !== undefined) {
            {{ item.expanded ? '▾' : '▸' }}
          }
          {{ item.node.name }}
        </div>
      }
    </div>
  `,
  styles: `
    .my-tree [role='treeitem'] {
      padding-block: 4px;
      border-radius: 6px;
      cursor: default;
    }
    .my-tree [aria-selected='true'] {
      background: teal;
      color: white;
    }
  `,
})
export class HeadlessTree {
  readonly schema = databaseSchema();
  readonly skipSingleParents = skipSingleParents;
}
