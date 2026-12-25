---
description: Load tables from a file, your own API or SQL.
---

# Loading data

Give `provideDuckDB()` the names of your tables, and where each one comes from. They load once, and every query waits for them.

<Example name="guide/load-tables" />

| Your data is               | Use                                 |
| -------------------------- | ----------------------------------- |
| a file with a URL          | [the URL](#from-a-file-on-a-server) |
| behind your own API        | [`fromHttp()`](#from-your-own-api)  |
| somewhere else             | [a function](#from-anywhere-else)   |
| a table made from others   | [`init`](#with-your-own-sql)        |
| a file that the user picks | [`tableResource()`](#picked-files)  |

## From a file on a server

Write the URL, and DuckDB downloads the file.

- The end of the URL says what the file is: `.csv`, `.tsv`, `.parquet`, `.json`, `.jsonl` or `.ndjson`.
- A relative URL starts from the page's base URL.
- A file on another origin needs CORS.
- For CSV and TSV you see one more request, for the first 1,000 bytes. DuckDB would make a table of a [web page](/guide/errors#start-failed) too, so ngx-duckkit looks first.

For large tables, use Parquet. The files are small, and the columns keep their types.

::: info Parquet and JSON need one more download
DuckDB gets its Parquet and JSON readers from `extensions.duckdb.org` when it first needs them. You can also [serve them yourself](/guide/self-hosting#extensions). CSV needs nothing more.
:::

## From your own API

`fromHttp()` downloads the file with Angular's `HttpClient`. So your interceptors run, and the user stays signed in.

When the URL does not end with the format, add it: `fromHttp('/api/orders', { format: 'json' })`. The JSON should be a list of objects, or one object on each line.

All these files download at the same time.

To show how far a download is, give `onProgress`. It is called in an injection context, so it can `inject()` a service of your app, also in `provideDuckDB()`:

<Example name="guide/http-progress" />

- `loaded` counts the bytes of the file, after unpacking. It is never more than `total`.
- `total` is `undefined` when nobody knows it: the server compresses the file, or gives no length. It is also so for a file on another origin, unless that server sends `Access-Control-Expose-Headers: *`, as the page cannot see whether the file is compressed.
- The last call, when the file has arrived, has `total` equal to `loaded`. It is the only one when an interceptor answers by itself, such as a cache.
- `refresh()` calls it too.
- If it throws, the download ends and the table does not load.

## From anywhere else

Write a function that returns the bytes of a file and their format:

<Example name="guide/load-function" />

- You can call `inject()` in it, before the first `await`.
- `signal` stops the download when nobody needs it any more, for example when another table fails.
- `refresh` is `true` when you ask for [newer data](#loading-newer-data). Then do not take it from a cache.

## With your own SQL

`init` runs once, after the `tables` and before the first query. Use it to build one table from another, to pick columns, or to change settings:

<Example name="guide/load-sql" />

- `init` also gets `db`, the DuckDB-WASM API, and can call `inject()` before its first `await`.
- A URL in your SQL must be a full one, with `https://`.

::: warning Use the `connection` that `init` gets
`DuckDB.query()` waits for `init` to end. If `init` waits for `DuckDB.query()`, both wait forever.
:::

## From a file that the user picks {#picked-files}

`tableResource()` makes a table of a file, and drops it when the component is gone. `chain()` takes the table into a query, which [waits for it](/guide/queries#using-the-result-of-another-resource):

<Example name="guide/picked-file" />

- The end of the file's name says what the file is, as for a URL. For another name, add the format: `tableResource(() => this.file(), { format: 'csv' })`.
- For the next file there is a new table, and the query runs again. While there is no file, both are `idle`.
- Each table has a name of its own, which you never see. So you can use the component twice on a page.
- When DuckDB cannot read the file, `table.error()` says why, and the query fails too. `table.reload()` tries again.

The function can also return SQL. Then a slow query runs once, and faster ones read its rows. If it names a table with [`table()`](/guide/queries#table), it runs again when that table changes.

### Large Parquet files {#views}

With `{ view: true }`, DuckDB does not load the file. Each query reads only the parts that it needs. So the first one is fast, and the file does not have to fit into memory. Use this for Parquet: of a CSV or JSON file, each query would read everything again.

If the file changes on the disk, the queries fail until people pick it again.

### What it is not for {#temporary}

- **To keep the data.** The table is a temporary one: it is gone after a reload, also with [`opfs()`](/guide/persistence). The [file upload](/components/upload) makes tables that stay.
- **To show it elsewhere.** Only the queries of this page find the table. The [SQL editor](/components/sql-editor#its-own-connection), the schema tree and other tabs do not.
- **To set how DuckDB reads the file**, such as the separator or the types. Then write the SQL yourself, as in [this example](/examples/csv-viewer).
- **To give memory back to the browser.** When a table is gone, DuckDB uses its memory for the next one. The browser gets it back when DuckDB stops.

## Loading newer data

What you load is a copy. `refresh()` gets one of your `tables` again, and replaces it. A resource that names the table with [`table()`](/guide/queries#table) then runs again by itself:

<Example name="guide/newer-data" />

- Queries use the old rows until the new file is there.
- If it fails, the table keeps its rows, and you get a [`refresh-failed`](/guide/errors#other-errors) error.
- The browser asks the server for the file, even when it still has a copy.
- In a CSV or JSON file, a column of numbers or dates keeps its type. When a new value does not fit, such as `n/a`, the refresh fails. Whole numbers can become fractions. With [`incremental()`](#incremental) the type can change.
- The whole table is new, so changes that people made in it are gone.
- If the new file is an empty list, `[]`, the table loses its rows and keeps its columns.
- A table that `init` made from this one stays as it is.

For a table that is not in `tables`, run `CREATE OR REPLACE TABLE` with `DuckDB.exec()`, and name it in [`changes`](/guide/queries#changes). Does your SQL read a URL? Then change the URL each time, for example with `?v=2` at its end. DuckDB keeps the file of a URL, and does not ask the server again.

TanStack Query needs [one more step](/guide/tanstack-query#loading-newer-data).

## Getting only what changed {#incremental}

Is the table large, and do only a few rows change? Then let your server send just those. Write the table as an object, with `incremental()` next to its `source`:

<Example name="guide/changed-rows" />

The first time, `source` loads the whole table. After that, `refresh()` calls `changes`, and puts the rows that come back into the table. Resources run again only when a row is different.

| Option    | What it is                                                                                                                                                                          |
| --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `changes` | A function that gets the highest `version` from the server, as text, and returns a source like any other                                                                            |
| `key`     | The column that tells the rows apart, or a list of columns. A row with a key that is there replaces the old one, and other rows are added                                           |
| `version` | A column that grows each time a row changes: a number that your server counts up, or a time in UTC                                                                                  |
| `deleted` | A column that marks the rows to take out, with `true`, `1` or a time. You can leave it out, but then a row that the server no longer has stays until you load the whole table again |

To load the whole table again, call `refresh('stock', { full: true })`. Do this for a new column too: columns that the table does not have yet are left out.

::: details What your server should send

- **Whole rows**, not only the values that changed. What is missing in a JSON row becomes `NULL`.
- **Rows with a `version` from `since` on**, so `>=` and not `>`. When the version is a time, start a few seconds earlier, or you can miss a slow write. Rows that you already have do no harm.
- **`[]` or an empty answer** when nothing changed. A CSV file with only its header is fine too.

A time arrives in `since` like this: `2026-12-23T10:00:00.000000Z`.

:::

- A row that people changed in the browser stays as it is until the server has a change for it.
- If a value does not fit its column, such as `7.5` in a column of whole numbers, the whole table loads again.
- It needs DuckDB 1.4 or later. The one that npm installs is newer.

## Good to know

- **If a table does not load**, queries fail with a `DuckDBStartError` that names the table. The next query tries to load everything again.
- **An empty file does not load**, because it does not say what the columns are.
- **A table that is already there is replaced**, with all its rows. This matters only for a database that you give with [`instantiate`](/api#provide-duckdb). With [`storage`](/guide/persistence#tables-load-once), the table stays as it is.
- **To save memory, load only the columns you need**: `CREATE TABLE orders AS SELECT id, amount FROM '…'` in `init`.
