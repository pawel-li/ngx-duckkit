---
description: Drop CSV, Parquet and JSON files into DuckDB tables, from Angular.
---

# File upload

`ngx-duckkit-upload` turns files that people drop or pick into DuckDB tables. Nothing is sent to a server.

```bash
npm install ngx-duckkit-upload ngx-duckkit @duckdb/duckdb-wasm
```

For the styled component, [set up the styles](/components/#styles).

## Use it

```html
<dk-file-upload (imported)="schema.reload()" />
```

`Q1 Sales.csv` becomes the table `q1_sales`. The component lists each file with its rows, or why it failed.

| Input or output | Purpose                                                            |
| --------------- | ------------------------------------------------------------------ |
| `[importer]`    | Your own `fileImports()`, to give it options                       |
| `[maxSize]`     | The largest file to take, in bytes                                 |
| `disabled`      | Takes no files; the browser does not open a dropped one either     |
| `[classes]`     | Classes for `dropzone`, `button`, `hint`, `item` and `error`       |
| `(imported)`    | The files that became tables, each with its `table` and `rowCount` |

Content replaces the text under the button.

## fileImports()

```ts
import { FILE_READERS, fileImports } from 'ngx-duckkit-upload';

readonly importer = fileImports({
  onConflict: 'replace',
  readers: { ...FILE_READERS, '.log': 'read_csv' },
});
```

| Option       | Purpose                                                                                                      |
| ------------ | ------------------------------------------------------------------------------------------------------------ |
| `onConflict` | When the table exists: `'rename'` (default) makes `sales_2`, `'replace'` replaces it                         |
| `schema`     | The schema for the tables. Defaults to `main`                                                                |
| `readers`    | File extensions, and the DuckDB function that reads each. Defaults to CSV, TSV, Parquet, JSON and JSON Lines |

It gives `add(files)`, `imports()` with the state of each file, `dismiss(id)`, and `accept` for a dropzone.

Rows of a CSV file that are shorter than the others get `NULL` in the columns they lack.

A resource that [names the table](/guide/queries#table) with `table('sales')` runs again when a new file replaces it.

The tables are gone after a reload, unless you [keep the database](/guide/persistence).

::: info Size
A file is read into memory, copied into a table and let go of, so for a moment it takes twice its size. DuckDB downloads its Parquet and JSON readers on first use, from `extensions.duckdb.org` or [your own server](/guide/self-hosting#extensions).
:::

## Headless: dkDropzone

Takes files and checks them, and leaves the rest to you:

```html
<div dkDropzone #zone="dkDropzone" [accept]="importer.accept" (dropped)="importer.add($event)">
  <button type="button" (click)="zone.open()">Choose files</button>
</div>
```

It has `accept`, `multiple`, `maxSize` and `disabled`. `(rejected)` gives each file it did not take, with the reason: `type`, `size` or `count`. While files are over it, it has a `data-dragging` attribute, for `data-dragging:bg-accent` in Tailwind.
