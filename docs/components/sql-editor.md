---
description: An SQL editor for Angular, connected to DuckDB as a resource.
---

# SQL editor

`ngx-duckkit-sql-editor` edits SQL with [CodeMirror](https://codemirror.net), runs it in the page's DuckDB, and marks the place of an error.

```bash
npm install ngx-duckkit-sql-editor ngx-duckkit @duckdb/duckdb-wasm
```

For the styled component, [set up the styles](/components/#styles).

## Use it

`sqlRunner()` connects the editor to the database. Its `rows` is a resource, like the one from `sqlResource()`:

```ts
import { sqlRunner } from 'ngx-duckkit-sql-editor';
import { SqlEditor } from 'ngx-duckkit-sql-editor/ui';

@Component({
  selector: 'app-query',
  imports: [SqlEditor],
  template: `
    <dk-sql-editor [(value)]="text" [error]="runner.error()" [running]="runner.rows.isLoading()" (run)="runner.run($event)" />
    @if (runner.rows.hasValue()) {
      <p>{{ runner.rows.value().length }} rows</p>
    }
  `,
})
export class Query {
  readonly text = signal('SELECT 1 AS n');
  readonly runner = sqlRunner({ limit: () => 100 });
}
```

The Run button, Ctrl+Enter or Cmd+Enter runs the selection, or everything when nothing is selected.

::: warning
The text runs as it is, with everything your database allows, `DROP TABLE` included. Only run text from the person using the page.
:::

## sqlRunner()

| Option     | Purpose                                                                                                                                                          |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `limit`    | A function with the most rows to return, so that `SELECT *` from a huge table does not fill the memory. A new limit runs the last query again, unless it writes. |
| `injector` | Needed only outside an injection context.                                                                                                                        |

| Member      | What it gives                                                                                  |
| ----------- | ---------------------------------------------------------------------------------------------- |
| `rows`      | The resource, idle until the first `run()`                                                     |
| `columns()` | The columns of `rows`, as `{ name, type }`: see below                                          |
| `error()`   | `{ message, position }`, for the editor's `error` input. The position is in the editor's text. |
| `limited()` | Whether the result was cut at the limit                                                        |
| `run()`     | Takes the editor's `run` event, or text. The same text runs again; blank text does nothing.    |
| `cancel()`  | Stops the last run, if it only reads: see below                                                |

Several statements run one after the other, up to the first that fails. The rows are those of the last one.

A new `run()` stops one that only reads, and replaces it. Statements that write finish first, so none is left half done.

Run `BEGIN` and `COMMIT` together. A transaction that the text leaves open is rolled back, with an error that says so.

### Cancel

The Run button is off while a query runs, so add a button that stops it:

```html
@if (runner.rows.isLoading()) {
<button (click)="runner.cancel()">Cancel</button>
}
```

`rows` is `idle` then, without a value or an error, and the result does not appear later. When nothing runs, `cancel()` does nothing.

- It does nothing either for text that writes, or that has anything else than queries in it, such as `SET` or `EXPLAIN ANALYZE`. All of that runs to its end.
- That includes every statement between `BEGIN` and `COMMIT`, also a slow `SELECT`.
- DuckDB works in steps of about 0.1 seconds and stops after one, so the next run starts soon. A step takes longer while it reads a file over the network.
- A query that returns an `ENUM` inside a list or a struct, and a `SUMMARIZE` without a `limit`, cannot be stopped. `rows` is `idle` at once, but the next run waits until DuckDB is done.

### Columns

`columns()` gives the name and type of each column, in the order of the query. They are there for an empty result too, so a table can still show its headers. There are none while `rows` has no result, or when you `set()` rows of your own.

The type says [what the values are in JavaScript](/guide/results#columns), so that a date does not show as a number:

```html
@for (row of runner.rows.value(); track $index) {
<tr>
  @for (column of runner.columns(); track column.name) {
  <td>{{ column.type === 'date' ? ($any(row[column.name]) | date: 'mediumDate' : 'UTC') : row[column.name] }}</td>
  }
</tr>
}
```

### Its own connection

Each `sqlRunner()` has a connection of its own, to the same database:

- `USE`, `SET` and temporary tables stay for its next run, and do not change the app's queries. It starts with the settings that `init` made.
- It does not see temporary tables or variables of the app, nor the app those of the editor.
- The app's queries also run while a long one runs in the editor. They wait for one that returns an `ENUM` inside a list or a struct, or writes with `RETURNING`.
- When both change the same rows at the same time, DuckDB rejects one of them with a conflict.

Settings that DuckDB has only once, such as `threads` and `memory_limit`, change for the whole app, and so do `SET GLOBAL` and some `PRAGMA`s.

`EXPLAIN` and `PRAGMA` run without the limit, as DuckDB does not allow one there.

## dk-sql-editor

| Input or output        | Purpose                                                                                          |
| ---------------------- | ------------------------------------------------------------------------------------------------ |
| `[(value)]`            | The text                                                                                         |
| `[completion]`         | Tables and columns to suggest: `{ orders: ['id', 'amount'] }`, or a schema tree's `completion()` |
| `[error]`              | Shows the message, and marks the place                                                           |
| `running`              | Turns the button and the key off                                                                 |
| `readOnly`             | Shows the text without editing                                                                   |
| `placeholder`, `label` | The text while empty, and the accessible name                                                    |
| `[classes]`            | Classes for `toolbar`, `run`, `editor` and `error`                                               |
| `(run)`                | `{ text, from }`: what to run, and where it starts                                               |

Content goes into the toolbar, before the Run button.

## Headless: dkEditor

The directive turns an element into the editor. It takes the font and colors of the element.

```html
<div dkEditor #editor="dkEditor" [(value)]="text" (run)="runner.run($event)"></div>
<button (click)="editor.submit()">Go</button>
```

It has the inputs above except `running` and `classes`, and more:

- `[extensions]`: [CodeMirror extensions](https://codemirror.net/docs/extensions/), which win over the editor's own. Give it a value that stays the same, not a new array on each check.
- `insert(text)`, `focus()` and `submit()`.
- `view()`: the CodeMirror `EditorView`, for anything else.

Style the SQL through the classes `tok-keyword`, `tok-string`, `tok-number`, `tok-typeName` and `tok-comment`.

Tab moves the focus out of the editor, as people who use a keyboard expect. To indent with it, pass `keymap.of([indentWithTab])` from CodeMirror as an extension.
