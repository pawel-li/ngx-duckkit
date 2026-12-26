---
description: A tree of the tables and columns in DuckDB, for Angular.
---

# Schema tree

It shows what is in the database: tables, views and their columns.

<Example name="components/schema-tree" live />

Click a table to see its columns. Point at one to see **Count**, a button that this example adds.

## Install

```bash
npm install ngx-duckkit-schema-tree ngx-duckkit @duckdb/duckdb-wasm
```

Then [set up the styles](/components/#styles).

## databaseSchema() {#databaseschema}

It reads the tables from DuckDB.

| Member                   | What it gives                                                                                                 |
| ------------------------ | ------------------------------------------------------------------------------------------------------------- |
| `nodes()`                | The tree. It stays while it is read again                                                                     |
| `reload()`               | Reads the tables again                                                                                        |
| `completion()`           | The names that the [SQL editor](/components/sql-editor#dk-sql-editor) can suggest, for its `completion` input |
| `isLoading()`, `error()` | As for a resource                                                                                             |

The tree follows by itself:

- what people run in the [SQL editor](/components/sql-editor)
- files from the [upload](/components/upload)
- [`refresh()`](/guide/loading-data#loading-newer-data)
- a query with [`changes`](/guide/queries#changes), also one that creates or drops a table
- all of these in other tabs, when they [share the database](/guide/persistence#tabs)
- a new start of DuckDB, after a [crash of the worker](/guide/good-to-know#if-the-worker-fails) or a [shared-tab restart](/guide/persistence#tabs)

DuckDB does not tell of any other change. So call `reload()` (or `duckdb.notifyChanged()` to also notify resources and other shared `opfs()` tabs) after a write without `changes`, or on [a connection of your own](/guide/good-to-know#connection-is-shared).

Pass `{ runner }` (`databaseSchema({ runner: this.runner })`) to query a [`sqlRunner()`](/components/sql-editor#sqlrunner)'s private connection once it is open, so temporary tables created in the editor appear in `nodes()` and at the top level of `completion()` (taking precedence over `main` tables with the same name, as DuckDB resolves them, while remaining under `temp`).

Call it in a class field or a constructor, or give it an `injector`.

### What is in a node

| Field                    | What it is                                                  |
| ------------------------ | ----------------------------------------------------------- |
| `kind`                   | `'database'`, `'schema'`, `'table'`, `'view'` or `'column'` |
| `id`, `name`, `children` | Its unique id, its name, and what is under it               |
| `path`                   | Its full name in parts, for `sqlIdentifier(...node.path)`   |
| `dataType`, `nullable`   | For a column                                                |
| `rowCount`               | For a table: about how many rows it has                     |

`toSchemaTree(rows)` makes such a tree from rows of your own, one for each column. Their type is `SchemaRow`, ordered by database, schema, table, and column (as `databaseSchema()` queries them).

## dk-schema-tree {#dk-schema-tree}

| Input or output      | What it is for                                                                                                    |
| -------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `[nodes]`            | The tree to show                                                                                                  |
| `filterable`         | Adds a field to search tables and columns                                                                         |
| `[(filter)]`         | Two-way model for the filter text when `filterable` is enabled                                                    |
| `skipSingle`         | Leaves out the database and the schema when there is only one                                                     |
| `[(selected)]`       | The `id` of the selected node                                                                                     |
| `[(expansion)]`      | What people opened (`true`) and closed (`false`), by `id`. It is plain data, so you can keep it in `localStorage` |
| `(activated)`        | Enter or a double click on a node                                                                                 |
| `label`              | Its name for screen readers. It wins over the one in the [labels](#tree-labels)                                   |
| `class`, `[classes]` | Classes for the tree, and for its parts: `filter`, `item`, `icon`, `name`, `detail`, `actions` and `empty`        |

- `*dkSchemaTreeActions` puts your buttons at the end of each row.
- What else you put between the tags shows when there are no tables.

### Labels {#tree-labels}

`provideSchemaTreeLabels()` puts the words of the tree in another language:

<Example name="components/tree-labels" live />

[More about labels](/components/#labels).

## Headless: dkTree {#headless-dktree}

The directives know what is open and selected, and they handle [the keys of a tree](https://www.w3.org/WAI/ARIA/apg/patterns/treeview/). You write the rows. They are a flat list:

<Example name="components/headless-tree" live />

`dkTree` has the inputs `filter`, `selected` and `expansion`, and the output `activated`. Its methods are `select(node)` and `toggle(item)`.

`skipSingleParents()` leaves out a database and a schema that are alone, as `skipSingle` does.
