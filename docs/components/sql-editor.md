---
description: An SQL editor for Angular that runs its text in DuckDB.
---

# SQL editor

An editor with colors, suggestions and marks for mistakes, made with [CodeMirror](https://codemirror.net). `sqlRunner()` connects it to DuckDB.

<Example name="components/sql-editor" live />

**Run**, Ctrl+Enter or Cmd+Enter runs the text that is selected, or all of it.

::: warning
The text runs as it is. It can do everything that your database allows, `DROP TABLE` too. Run only text from the person who uses the page.
:::

## Install

```bash
npm install ngx-duckkit-sql-editor ngx-duckkit @duckdb/duckdb-wasm
```

Then [set up the styles](/components/#styles).

## sqlRunner() {#sqlrunner}

It takes the editor's `run` event, and gives you a resource with the rows.

| Member      | What it gives                                                                                              |
| ----------- | ---------------------------------------------------------------------------------------------------------- |
| `run()`     | Runs the event of the editor, or a text                                                                    |
| `rows`      | A resource, as from `sqlResource()`. It is idle until the first `run()`                                    |
| `columns()` | The [names and types](#columns) of the columns                                                             |
| `error()`   | `{ message, position }`, for the `error` input of the editor                                               |
| `limited()` | Whether there were more rows than the limit                                                                |
| `query()`   | The last statement text executed (or running), or `undefined` before the first run                         |
| `toFile()`  | Exports the full (unlimited) rows of the last read statement on the runner's connection (sees temp tables) |
| `cancel()`  | [Stops](#cancel) a query                                                                                   |

It has four options:

- `limit`: a function that gives the most rows to return (a whole number from `0`, or `undefined` for no limit), so `SELECT *` from a large table does not fill the memory. When the limit changes, the last query runs again, unless it writes.
- `timeout`: how long a statement [may take](#timeout), in milliseconds.
- `keepPrevious`: `true` keeps the previous `rows`, `columns` and `limited` values on show while a new query loads (going idle via `cancel()` clears them).
- `injector`: only when you call it outside a class field or a constructor.

A text can have several statements. They run one after the other and stop at the first mistake. You get the rows of the last one.

### Your app follows {#changes}

Nobody knows which tables a text changes. So after one that writes, every resource that names a table with [`table()`](/guide/queries#table) runs again, and the [schema tree](/components/schema-tree) reads the tables again. With a [shared database](/guide/persistence#tabs), this happens in the other tabs too.

- It happens once, at the end of the text. If a statement fails, DuckDB keeps what those before it did, so it happens then too.
- A text that only reads changes nothing, and neither does a transaction that ends in `ROLLBACK`.

### Cancel {#cancel}

The Run button is off while a query runs. So give people a button to stop it:

<Example name="components/cancel" live />

After `cancel()`, `rows` is idle, with no value and no error.

It only stops text that reads. Text that writes goes on to its end, so nothing is left half done.

::: details What else cannot be stopped?

- Text with anything else than queries in it, such as `SET` or `EXPLAIN ANALYZE`.
- Everything between `BEGIN` and `COMMIT`, also a slow `SELECT`.
- A query that returns an `ENUM` inside a list or a struct, and a `SUMMARIZE` without a `limit`. `rows` is idle at once, but the next run waits until DuckDB is done.

DuckDB works in steps of about 0.1 seconds and stops after one. A step takes longer while it reads a file from the network.

:::

A new `run()` also stops the one before it, when that one only reads.

### A time limit {#timeout}

With `sqlRunner({ timeout: 10_000 })`, a statement that takes longer than 10 seconds fails. `error()` says so, and `rows.error()` has the code [`query-timeout`](/guide/errors#other-errors).

- Each statement has the whole time. After one that takes too long, those that follow do not run.
- DuckDB stops, and undoes what that statement wrote. This works for statements that write too, unlike `cancel()`. What the statements before it did stays.
- What [cannot be stopped](#cancel) goes on, and a write with `RETURNING` is then done all the same. Now and then, DuckDB also takes a `CREATE TABLE … AS` in one step, and runs it to its end. The error is there at once, but the next run waits until DuckDB is done. A transaction is rolled back then.

### Columns {#columns}

`columns()` has the name and the type of each column, in the order of the query. It is there for an empty result too, so your table can still show its headers. Use the type to show a date as a date, and not as a number:

<Example name="components/columns" live />

These are the types [on the page about results](/guide/results#columns).

### Check the rows

A query can be right, and its rows still not what your app needs. Give them to [`parseRows()`](/api#other-exports) with a schema from Zod, Valibot or ArkType. It throws at the first row that is wrong, and says why:

<Example name="components/checked-rows" live />

Press **Run**. The query takes 50 off each amount, and the schema wants every amount above zero. Take ` - 50` out and run it again: now every row is an order.

`runner.rows` keeps the rows as DuckDB gave them, so you can still show the wrong ones. For the rest of your app, take the rows from `await parseRows()`, which have the type of the schema. The example only looks for the error, and its schema has no async checks, so it needs no `await`.

### It has a connection of its own {#its-own-connection}

What people do in the editor does not change the queries of your app:

- `USE`, `SET` and temporary tables stay in the editor, for its next run too.
- A slow query in the editor does not hold up the app.
- A transaction must end in the text that starts it. If the `COMMIT` is missing, everything is undone, with an error that says so.
- To show the editor's temporary tables in the schema tree and completions, pass `{ runner }` to [`databaseSchema()`](/components/schema-tree#databaseschema).

::: details Where the two still meet

- Both work on the same tables. When both change the same rows at the same time, one of them fails with a conflict.
- DuckDB has some settings only once, such as `threads` and `memory_limit`. A `SET` for these, a `SET GLOBAL` and some `PRAGMA`s change the whole app.
- The app waits for a query that returns an `ENUM` inside a list or a struct, or that writes with `RETURNING`.
- `EXPLAIN` and `PRAGMA` run without the limit, as DuckDB does not allow one there.

:::

## dk-sql-editor {#dk-sql-editor}

| Input or output        | What it is for                                                                                                                           |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `[(value)]`            | The text                                                                                                                                 |
| `(run)`                | `{ text, from }`: what to run, and where it starts in the editor                                                                         |
| `[error]`              | Shows a message and marks the place (out-of-range positions clamp safely into the text)                                                  |
| `running`              | Turns the button and the keys off                                                                                                        |
| `[completion]`         | Names to suggest: `{ orders: ['id', 'amount'] }`, or [`schema.completion()`](/components/schema-tree#databaseschema) for all your tables |
| `[extensions]`         | Extra [CodeMirror extensions](https://codemirror.net/docs/extensions/), combined with the component's label phrases                      |
| `readOnly`             | Shows the text, but nobody can change it                                                                                                 |
| `placeholder`, `label` | The text in an empty editor, and its name for screen readers. They win over the [labels](#editor-labels)                                 |
| `class`, `[classes]`   | Classes for the editor, and for its parts: `toolbar`, `run`, `editor` and `error`                                                        |

What you put between the tags goes into the toolbar, before the Run button.

`SqlEditor` also exposes `insert(text)`, `focus()`, and `submit()` directly on the component (delegating to the `dkEditor` inside).

### Labels {#editor-labels}

`provideSqlEditorLabels()` puts the words of the editor in another language. This one can switch while it runs:

<Example name="components/editor-labels" live />

The message of an error comes from DuckDB, and [stays English](/components/#labels).

## Headless: dkEditor {#headless-dkeditor}

`dkEditor` turns your own element into the editor. It takes the font and the colors of that element:

<Example name="components/headless-editor" live />

It has the inputs of `dk-sql-editor`, without `running` and `classes`. And it has more:

| Member         | What it does                                                                                                                                         |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `submit()`     | Runs the text, as the keys do                                                                                                                        |
| `insert(text)` | Puts a text at the cursor, or in place of what is selected                                                                                           |
| `focus()`      | Moves the cursor into the editor                                                                                                                     |
| `view()`       | CodeMirror's `EditorView`, for everything else                                                                                                       |
| `[extensions]` | More [CodeMirror extensions](https://codemirror.net/docs/extensions/). They win over the ones it has. Keep the list in a field, so it stays the same |

The words of the SQL have classes for your colors: `tok-keyword`, `tok-string`, `tok-number`, `tok-typeName` and `tok-comment`.

For the few words that CodeMirror says to screen readers, add [`EditorState.phrases`](https://codemirror.net/examples/translate/) to `extensions`.

The Tab key leaves the editor, which people who only use a keyboard need. To indent with it, add `keymap.of([indentWithTab])` from CodeMirror to `extensions`.

In the styled component, `insert()`, `focus()`, `submit()`, and `[extensions]` are available directly; `view()` is on `editor()`.

Do you have a CodeMirror editor of your own already? `sql({ dialect: duckdbDialect })` gives it the words of DuckDB. `sql` is from `@codemirror/lang-sql`, and `duckdbDialect` from `ngx-duckkit-sql-editor`.
