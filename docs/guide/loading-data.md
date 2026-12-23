---
description: Load tables from a file, your own API or SQL.
---

# Loading data

Give `provideDuckDB()` the names of your tables, and where each one comes from. They load once, and every query waits for them.

<Example name="guide/load-tables" />

| Your data is               | Use                                  |
| -------------------------- | ------------------------------------ |
| a file with a URL          | [the URL](#from-a-file-on-a-server)  |
| behind your own API        | [`fromHttp()`](#from-your-own-api)   |
| somewhere else             | [a function](#from-anywhere-else)    |
| a table made from others   | [`init`](#with-your-own-sql)         |
| a file that the user picks | [this example](/examples/csv-viewer) |

## From a file on a server

Write the URL, and DuckDB downloads the file.

- The end of the URL says what the file is: `.csv`, `.tsv`, `.parquet`, `.json`, `.jsonl` or `.ndjson`.
- A relative URL starts from the page's base URL.
- A file on another origin needs CORS.

For large tables, use Parquet. The files are small, and the columns keep their types.

::: info Parquet and JSON need one more download
DuckDB gets its Parquet and JSON readers from `extensions.duckdb.org` when it first needs them. CSV needs nothing more.
:::

## From your own API

`fromHttp()` downloads the file with Angular's `HttpClient`. So your interceptors run, and the user stays signed in.

When the URL does not end with the format, add it: `fromHttp('/api/orders', { format: 'json' })`. The JSON should be a list of objects, or one object on each line.

All these files download at the same time.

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

## Loading newer data

What you load is a copy. `refresh()` gets one of your `tables` again, and replaces it. A resource that names the table with [`table()`](/guide/queries#table) then runs again by itself:

<Example name="guide/newer-data" />

- Queries use the old rows until the new file is there.
- If it fails, the table keeps its rows, and you get a [`refresh-failed`](/guide/errors#other-errors) error.
- The browser asks the server for the file, even when it still has a copy.
- The whole table is new, so changes that people made in it are gone.
- A table that `init` made from this one stays as it is.

For a table that is not in `tables`, run `CREATE OR REPLACE TABLE` with `DuckDB.query()`. Then call `reload()` on the resources that read it. Does your SQL read a URL? Then change the URL each time, for example with `?v=2` at its end. DuckDB keeps the file of a URL, and does not ask the server again.

TanStack Query needs [one more step](/guide/tanstack-query#loading-newer-data).

## Good to know

- **If a table does not load**, queries fail with a `DuckDBStartError` that names the table. The next query tries to load everything again.
- **A table that is already there is replaced**, with all its rows. This matters only for a database that you give with [`instantiate`](/api#provide-duckdb). With [`storage`](/guide/persistence#tables-load-once), the table stays as it is.
- **To save memory, load only the columns you need**: `CREATE TABLE orders AS SELECT id, amount FROM '…'` in `init`.
