---
description: Load tables from a file, your own API or SQL.
---

# Loading data

Give `provideDuckDB()` the names of your tables, and where each one comes from. They load once, and every query waits for them.

<Example name="guide/load-tables" />

| Your data is                          | Use                                 |
| ------------------------------------- | ----------------------------------- |
| a file with a URL                     | [the URL](#from-a-file-on-a-server) |
| behind your own API                   | [`fromHttp()`](#from-your-own-api)  |
| somewhere else                        | [a function](#from-anywhere-else)   |
| a table made from others              | [`init`](#with-your-own-sql)        |
| a CSV file with commas in its numbers | [`csv`](#csv)                       |
| a file that the user picks            | [`tableResource()`](#picked-files)  |
| rows that your app already has        | [`tableResource()`](#app-rows)      |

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

It also forwards Angular `HttpClient` options: `headers`, `params`, `context`, `withCredentials`, and `transferCache`.

All these files download at the same time.

To show how far a download is, give `onProgress`. It is called in an injection context, so it can `inject()` a service of your app, also in `provideDuckDB()`:

<Example name="guide/http-progress" />

- `loaded` counts the bytes of the file, after unpacking. It is never more than `total`.
- `total` is `undefined` when nobody knows it: the server compresses the file, or gives no length. It is also so for a file on another origin, unless that server sends `Access-Control-Expose-Headers: *`, as the page cannot see whether the file is compressed.
- The last call, when the file has arrived, has `total` equal to `loaded`. It is the only one when an interceptor answers by itself, such as a cache.
- `refresh()` calls it too.
- If it throws, the download ends and the table does not load.

## From anywhere else

Write a function that returns the bytes of a file and their format (synchronously or as a `Promise`):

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

## CSV files, also European ones {#csv}

DuckDB finds out by itself how most CSV files are written. For the others, say it with `csv`, next to the `source`. This file has semicolons, commas in its numbers, days like `31.12.2025`, Polish letters in Windows-1250, and a row that is wrong:

<Example name="guide/european-file" />

The names are those of [`read_csv()`](https://duckdb.org/docs/stable/data/csv/overview#parameters) in DuckDB:

| Option                                                     | What it is for                                                                                                   |
| ---------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `delim`, `quote`, `escape`, `comment`, `new_line`          | The characters that the file uses                                                                                |
| `decimal_separator`, `thousands`                           | `','` and `'.'` for `1.234,50`                                                                                   |
| `dateformat`, `timestampformat`                            | How days and times are written: `'%d.%m.%Y'`                                                                     |
| `nullstr`                                                  | The text, or a list of texts, for "no value"                                                                     |
| `header`, `skip`, `names`                                  | Whether the first line has the names, how many lines to leave out before it, and other names                     |
| `types`, `columns`                                         | The types of some columns, or of all: `{ price: 'DECIMAL(10, 2)' }`. Give one of the two                         |
| `all_varchar`, `sample_size`, `auto_type_candidates`       | Makes every column text, how many rows DuckDB looks at to guess the types (`-1` for all), and which it may guess |
| `encoding`                                                 | How the letters are stored. See [Encodings](#encodings)                                                          |
| `ignore_errors`                                            | Leaves out the rows that DuckDB cannot read. See [Rows that are wrong](#rejected-rows)                           |
| `null_padding`, `strict_mode`, `parallel`, `max_line_size` | For files that do not follow the rules                                                                           |
| `compression`                                              | `'gzip'` or `'zstd'`. Add `format: 'csv'` to `fromHttp()`, as the name does not end with `.csv`                  |
| `rejects_table`, `rejects_scan`                            | Where DuckDB keeps the rows that it leaves out, for your own SQL                                                 |

- [`refresh()`](#loading-newer-data) and [`incremental()`](#incremental) read with the same options. When the changes also have a `deleted` column, use `types` and not `columns`. Changes in JSON are read without the options.
- [`tableResource()`](#picked-files) and the [file upload](/components/upload#csv) take `csv` too. People may pick a Parquet file there, which is then read without it.
- In `tables`, `csv` for a file that is not CSV is an error. So is a name that is not in the list.
- For your own SQL, `readCsv(url, options)` gives what comes after `FROM`.

### Rows that are wrong {#rejected-rows}

One wrong row, and the whole file does not load. With `ignore_errors: true`, DuckDB leaves out such rows. Always add `onRejectedRows`, or nobody knows that they are missing. It gets the `count`, and the `first` ten rows with their `line`, `reason`, `text` and, if one value was wrong, its `column`.

- It is called each time that DuckDB has read the file, also when no row was wrong. So you can put what it gets into a signal.
- It can `inject()` a service of your app.
- When DuckDB guesses the types, one `n/a` can make a column of numbers text, and then no row is wrong. Name the type in `types`.

### Encodings

DuckDB itself reads `'utf-8'`, `'utf-16'` and `'latin-1'`. Others, such as `'windows-1250'`, need an extension that does not exist for the browser. There ngx-duckkit has the browser turn the file into UTF-8, for every encoding that [`TextDecoder`](https://developer.mozilla.org/docs/Web/API/Encoding_API/Encodings) knows.

For a moment, the file is then in memory about three times. So this works only for a file that the page has in memory anyway: from `fromHttp()` or from your own function. With a URL as the source, or a file that people pick, DuckDB reads the file itself, and you get an error. For a picked file, you can do it yourself:

```ts
const text = new TextDecoder('windows-1250').decode(await file.arrayBuffer());
const readable = new File([text], file.name); // this one is UTF-8
```

## From a file that the user picks {#picked-files}

`tableResource()` makes a table of a file, and drops it when the component is gone. `chain()` takes the table into a query, which [waits for it](/guide/queries#using-the-result-of-another-resource):

<Example name="guide/picked-file" />

- The end of the file's name says what the file is, as for a URL. For another name, add the format: `tableResource(() => this.file(), { format: 'csv' })`.
- For the next file there is a new table, and the query runs again. While there is no file, both are `idle`.
- Each table has a name of its own, which you never see. So you can use the component twice on a page.
- For a CSV file with another separator, or commas in its numbers, add [`csv`](#csv).
- When DuckDB cannot read the file, `table.error()` says why, and the query fails too. `table.reload()` tries again.

The function can also return SQL. Then a slow query runs once, and faster ones read its rows. If it names a table with [`table()`](/guide/queries#table), it runs again when that table changes.

### Large Parquet files {#views}

With `{ view: true }`, DuckDB does not load the file. Each query reads only the parts that it needs. So the first one is fast, and the file does not have to fit into memory. Use this for Parquet: of a CSV or JSON file, each query would read everything again.

If the file changes on the disk, the queries fail until people pick it again.

### What it is not for {#temporary}

- **To keep the data.** The table is a temporary one: it is gone after a reload, also with [`opfs()`](/guide/persistence). The [file upload](/components/upload) makes tables that stay.
- **To show it elsewhere.** Only the queries of this page find the table. The [SQL editor](/components/sql-editor#its-own-connection), the schema tree and other tabs do not. For those, [copy it](#named-copy).
- **To give memory back to the browser.** When a table is gone, DuckDB uses its memory for the next one. The browser gets it back when DuckDB stops.

## Rows that your app already has {#app-rows}

`tableResource()` also takes an array of objects, from a signal, a store or a resource. So you can use SQL on them, and join them with your tables:

<Example name="guide/app-rows" live />

- **For a new array there is a new table**, and the queries that `chain()` it run again. They never see half of the rows. An array that you change in place is still the same one to a signal.
- When the rows change many times while DuckDB is busy, it gets only the last ones.
- For the rows of an `httpResource()`, write `tableResource(({ chain }) => chain(this.orders))`. The table then waits for them, and has their error.
- No extension is needed, as it is for a JSON file.

### The types of the columns {#app-row-types}

They come from the values of all rows. A key that a row does not have is `NULL` there.

| In your rows               | In DuckDB                                                  |
| -------------------------- | ---------------------------------------------------------- |
| whole numbers              | `BIGINT`                                                   |
| other numbers              | `DOUBLE`, and `NULL` for `NaN`                             |
| `bigint`                   | `BIGINT`, or `HUGEINT` if one is too large for that        |
| text                       | `VARCHAR`                                                  |
| `true` and `false`         | `BOOLEAN`                                                  |
| a `Date`                   | `TIMESTAMP`, in [UTC](/guide/results#dates-and-time-zones) |
| an array                   | a list, such as `VARCHAR[]`                                |
| an object                  | a `STRUCT`, with the fields of all rows                    |
| only `null` or `undefined` | `VARCHAR`                                                  |

With `types` you say it yourself, for some columns or for all:

```ts
readonly table = tableResource(() => this.orders(), {
  types: { id: 'INTEGER', day: 'DATE', price: 'DECIMAL(10, 2)' },
});
```

- **An empty array is an error without `types`**, because nobody knows the columns. With them, you get a table without rows. If you want no table, return `undefined`.
- **A column with two kinds of values**, such as `1` and `'XL'`, is an error that names the column. So is a value that does not fit the type that you gave.
- **As `VARCHAR`**, an object or an array becomes JSON text, and a number becomes text too. Use this when the objects have nothing in common.

### Many rows {#many-app-rows}

The page writes the rows as text for DuckDB, and does not react while it does. 100,000 rows with six columns took about half a second on a busy laptop, and objects inside the rows take longer. For more than that, let DuckDB [load a file](#from-a-file-on-a-server), which does not stop the page.

### A table with a name {#named-copy}

The table has a name that nobody else can use, and other tabs and the SQL editor do not see it. For them, copy it to a table of your own:

```ts
if (this.table.hasValue()) {
  const rows = this.table.value(); // the name of the table
  await this.duckdb.exec(sql`CREATE OR REPLACE TABLE orders AS FROM ${rows}`, {
    changes: ['orders'],
  });
}
```

This replaces all rows in one step, and what names the table in [`changes`](/guide/queries#changes) follows. The copy does not go with the component: drop it when you need it no more.

To list the tables that are there, use [`databaseSchema()`](/components/schema-tree#databaseschema). It is a signal that follows such changes, and you can use it without the tree.

## Loading newer data

What you load is a copy. `refresh()` gets one of your `tables` again, and replaces it. A resource that names the table with [`table()`](/guide/queries#table) then runs again by itself:

<Example name="guide/newer-data" />

- Queries use the old rows until the new file is there.
- If a full refresh fails before replacing the table, both the existing rows and the saved `maxAge` or `incremental()` version stay as they were, and you get a [`refresh-failed`](/guide/errors#other-errors) error.
- The browser asks the server for the file, even when it still has a copy.
- When this call is the one that starts DuckDB, the table loads only once.
- In a CSV or JSON file, a column of numbers or dates keeps its type. When a new value does not fit, such as `n/a`, the refresh fails, or leaves out the row with [`ignore_errors`](#rejected-rows). Whole numbers can become fractions. With [`incremental()`](#incremental) the type can change.
- The whole table is new, so changes that people made in it are gone.
- If the new file is an empty list, `[]`, the table loses its rows and keeps its columns.
- A table that `init` made from this one stays as it is. A SQL `VIEW` created in `init` reads the updated rows on query, but does not auto-trigger `sqlResource()` refreshes unless the resource also calls `table()` on the underlying base table(s) (or lists the view in `changes`).
- Use `duckdb.lastLoadedAt('orders')()` (Unix ms timestamp or `undefined`) and `duckdb.isRefreshing('orders')()` (boolean, ref-counted across overlapping refreshes) to show freshness and refresh state in your UI. Both are reactive signals (case-insensitive per table name); for tables with `maxAge` or `incremental()`, `lastLoadedAt()` also syncs across tabs sharing an `opfs()` database.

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
