---
description: A tree of the tables and columns in DuckDB, for Angular.
---

# Schema tree

`ngx-duckkit-schema-tree` shows what is in the database: databases, schemas, tables, views and columns.

```bash
npm install ngx-duckkit-schema-tree ngx-duckkit @duckdb/duckdb-wasm
```

For the styled component, [set up the styles](/components/#styles).

## Use it

```ts
import { SchemaNode, databaseSchema } from 'ngx-duckkit-schema-tree';
import { DkSchemaTreeActions, SchemaTree } from 'ngx-duckkit-schema-tree/ui';

@Component({
  selector: 'app-tables',
  imports: [SchemaTree, DkSchemaTreeActions],
  template: `
    <dk-schema-tree filterable [nodes]="schema.nodes()">
      <button *dkSchemaTreeActions="let node" (click)="preview(node)">Preview</button>
      Drop a file to begin.
    </dk-schema-tree>
  `,
})
export class Tables {
  readonly schema = databaseSchema();

  preview(node: SchemaNode): void {
    console.log(node.path);
  }
}
```

DuckDB does not tell when its tables change. Call `schema.reload()` after a query that may change them. After a [worker failure](/guide/good-to-know#if-the-worker-fails) it reloads by itself, once DuckDB runs again.

## databaseSchema()

| Member                   | What it gives                                                                                                                                 |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `nodes()`                | The tree. It stays while a reload runs.                                                                                                       |
| `completion()`           | Names to suggest, as SQL needs them (`far.orders` in an attached database), for the [SQL editor](/components/sql-editor)'s `completion` input |
| `isLoading()`, `error()` | As for a resource                                                                                                                             |
| `reload()`               | Reads the database again                                                                                                                      |

A node has a `kind`, `name`, `children` and `path`; a column also has its `dataType` and `nullable`, and a table its estimated `rowCount`. Use `path` to name the node in SQL, whatever characters are in it:

```ts
sql`SELECT * FROM ${sqlIdentifier(...node.path)} LIMIT 10`;
```

## dk-schema-tree

| Input or output | Purpose                                                                                   |
| --------------- | ----------------------------------------------------------------------------------------- |
| `[nodes]`       | The tree to show                                                                          |
| `filterable`    | Adds a field that filters tables and columns                                              |
| `skipSingle`    | Leaves out the database and the schema when there is only one                             |
| `[(selected)]`  | The `id` of the selected node                                                             |
| `[(expansion)]` | What people opened (`true`) and closed (`false`), by `id`: plain data, for `localStorage` |
| `label`         | The accessible name                                                                       |
| `[classes]`     | Classes for `filter`, `item`, `icon`, `name`, `detail`, `actions` and `empty`             |
| `(activated)`   | Enter or a double click on a node                                                         |

`*dkSchemaTreeActions` puts buttons at the end of each row. Other content shows when there are no tables.

## Headless: dkTree

The directives keep track of what is open and selected, and handle the keys of the [ARIA tree pattern](https://www.w3.org/WAI/ARIA/apg/patterns/treeview/). The items are a flat list, so each can be any element:

```html
<div [dkTree]="schema.nodes()" #tree="dkTree" aria-label="Tables">
  @for (item of tree.items(); track item.node.id) {
  <div [dkTreeItem]="item" [style.padding-left.rem]="item.level">{{ item.node.name }}</div>
  }
</div>
```

`dkTree` has the inputs `filter`, `selected` and `expansion`, the output `activated`, and `toggle(item)`.
