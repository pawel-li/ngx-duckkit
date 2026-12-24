---
description: Fill the database from Parquet, CSV, JSON or your own API.
---

# Loading data

Name the tables in `tables`, each with where it comes from. They load once, after DuckDB starts, and every query waits for them:

```ts
import { fromHttp, provideDuckDB } from 'ngx-duckkit';

provideDuckDB({
  tables: {
    orders: 'https://example.com/orders.parquet',
    regions: fromHttp('/api/regions', { format: 'json' }),
  },
});
```

If a table does not load, queries fail with a `DuckDBStartError` that names it, and the next query loads everything again. An empty file, or a response without a body, does not load either: it does not say what the columns are.

A table that already exists is replaced, data included. A database of your own, given with `instantiate`, may have one when loading starts. Only with [`storage`](/guide/persistence#tables-load-once) does it stay as it is.

## From a file on a server

Give the URL of a file, and DuckDB downloads it. The extension gives the format: `.csv`, `.tsv`, `.parquet`, `.json`, `.jsonl` or `.ndjson`. A relative URL starts from the page's base URL. A server on another origin must allow yours with CORS.

Parquet is the best choice for large tables: it is compressed, and it keeps column types.

::: info Extensions
DuckDB downloads its Parquet and JSON readers from `extensions.duckdb.org` when they are first needed, unless you [serve them yourself](/guide/self-hosting#extensions). CSV needs no download.
:::

## From your own API

`fromHttp()` downloads the file with Angular's `HttpClient`, so your interceptors apply, authentication included. Pass `format` when the URL has no extension that gives it:

```ts
provideDuckDB({
  tables: {
    orders: fromHttp('/api/orders', { format: 'json' }),
    prices: fromHttp('/files/prices.parquet'),
  },
});
```

These files download at the same time, before their tables are created. For JSON, the response should be an array of objects, or one object on each line.

## From anywhere else

A source can also be a function that returns the bytes of a file and their format. It runs in an injection context, so call `inject()` before the first `await`:

```ts
provideDuckDB({
  tables: {
    orders: async ({ signal }) => {
      const response = await fetch(inject(ORDERS_URL), { signal });
      return { data: new Uint8Array(await response.arrayBuffer()), format: 'csv' };
    },
  },
});
```

`signal` aborts when the file is no longer needed, as when another table fails.

## With your own SQL

Use `init` for everything else: to choose columns, build one table from others, or change settings. It runs once, after `tables` have loaded and before the first query:

```ts
provideDuckDB({
  tables: { orders: '/data/orders.csv' },
  init: async ({ connection }) => {
    await connection.query(`CREATE TABLE totals AS SELECT region, sum(amount) AS total FROM orders GROUP BY region`);
    await connection.query(`CREATE TABLE trips AS SELECT id, distance FROM 'https://example.com/trips.parquet'`);
  },
});
```

A URL in SQL must be absolute. `init` also receives `db`, the DuckDB-WASM API, and can call `inject()` before its first `await`. When it fails, queries fail with its error, and the next query starts again, tables included.

## From the user

Read a file the user picks, without uploading it: see [Open a CSV file](/examples/csv-viewer).

## Loading newer data

What `tables` and `init` load is a snapshot, taken on every page load unless you [keep the database](/guide/persistence). `refresh()` gets one of the `tables` from its source again and replaces it:

```ts
readonly #duckdb = inject(DuckDB);

readonly orders = sqlResource<Order>(
  ({ sql, table }) => sql`SELECT * FROM ${table('orders')} WHERE region = ${this.region()}`,
  { keepPrevious: true },
);

refresh() {
  return this.#duckdb.refresh('orders');
}
```

A resource that names the table with `table()` runs again by itself. One that writes `FROM orders` does not: call its `reload()`. `keepPrevious` holds the old rows until the new ones arrive, so nothing flashes.

- If the refresh fails, it rejects with the code `refresh-failed` and the table keeps its rows.
- For an empty JSON array, `[]`, the table loses its rows and keeps its columns.
- Queries go on with the old rows while the file downloads.
- The browser asks the server for the file even when its cache has a copy. In a function of your own, do so when `refresh` is `true`: `async ({ signal, refresh }) => …`.
- When two refreshes of one table overlap, the one called last wins.
- Tables that `init` made from it are not updated. For a table that is not in `tables`, run `CREATE OR REPLACE TABLE` with `DuckDB.query()`, and name it in [`changes`](/guide/queries#changes).
- What people changed in the table is replaced too.

With TanStack Query, [invalidate its queries](/guide/tanstack-query#loading-newer-data) after a refresh.

## Getting only what changed {#incremental}

For a large table of which little changes, have the server give only the rows that did. Write the table as an object, with `incremental` next to its `source`:

```ts
provideDuckDB({
  tables: {
    orders: {
      source: '/data/orders.parquet',
      incremental: {
        changes: (since) => fromHttp(`/api/orders/changes?since=${encodeURIComponent(since)}`, { format: 'json' }),
        key: 'id',
        version: 'updated_at',
        deleted: 'deleted',
      },
    },
  },
});
```

`source` still loads the whole table the first time. After that, `refresh('orders')` calls `changes` and merges what it gives into the table: rows with the same `key` are replaced, new ones are added, and those that are marked as `deleted` go. The resources that show the table run again only if a row is different. With [`opfs()`](/guide/persistence), the next visit goes on from there too.

- `changes` gets the highest version that came from the server, and returns a source like any other. It runs in an injection context.
- `key` is the column that tells the rows apart, or a list of columns.
- `version` is a column that grows with each change of a row: a number that the server counts up, or a time in UTC. A time arrives in `since` as `2026-12-23T10:00:00.000000Z`.
- `deleted` is a column that marks deleted rows, with `true`, `1` or the time when. Leave it out if the server deletes nothing, or cannot tell: then a row that is gone stays until the whole table loads again.

`refresh('orders', { full: true })` loads the whole table again. Do so for a new column, as those that the table does not have are left out.

::: tip What the server should do

- Give whole rows, not only the columns that changed. What a row in JSON leaves out becomes `NULL`.
- Give rows with a version **from** `since` on (`>=`), and better a few seconds before it when `version` is a time: a slow write may be seen late. Rows that are there already do no harm.
- For no changes, give `[]` or an empty response.
  :::

When the changes do not fit the columns of the table, such as `7.5` in one of whole numbers, the whole table loads again. A row that people changed stays as it is until the server has a change for it, which wins.

This needs a DuckDB-WASM with DuckDB 1.4 or later, for `MERGE`. The one that npm installs by default has it.

## Good practice

- **Use the `connection` that `init` receives.** `DuckDB.query()` waits for `init` to finish, so calling it inside `init` waits for ever.
- **Load only the columns you need**, to save memory: `CREATE TABLE orders AS SELECT id, amount FROM '…'` in `init`, instead of `tables`.
