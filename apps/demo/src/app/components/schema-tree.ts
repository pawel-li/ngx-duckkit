import { Component, signal } from '@angular/core';
import { sqlIdentifier, sqlResource } from 'ngx-duckkit';
import {
  SchemaNode,
  databaseSchema,
} from 'ngx-duckkit-schema-tree';
import {
  DkSchemaTreeActions,
  SchemaTree,
} from 'ngx-duckkit-schema-tree/ui';

@Component({
  selector: 'app-tables',
  imports: [SchemaTree, DkSchemaTreeActions],
  template: `
    <dk-schema-tree filterable [nodes]="schema.nodes()">
      <ng-container *dkSchemaTreeActions="let node">
        @if (node.kind === 'table') {
          <button
            type="button"
            class="cursor-pointer px-1 text-xs"
            (click)="table.set(node)"
          >
            Count
          </button>
        }
      </ng-container>
    </dk-schema-tree>

    @if (count.hasValue()) {
      <p>
        {{ table()?.path?.join('.') }} has
        <b>{{ count.value() }}</b> rows
      </p>
    }
  `,
})
export class Tables {
  readonly schema = databaseSchema();
  readonly table = signal<SchemaNode | undefined>(undefined);

  readonly count = sqlResource.scalar<number>(({ sql }) => {
    const node = this.table();
    if (!node) return undefined;
    const name = sqlIdentifier(...node.path);
    return sql`SELECT count(*) FROM ${name}`;
  });
}
