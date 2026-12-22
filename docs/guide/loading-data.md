---
description: Fill the database from Parquet, CSV, JSON or your own API.
---

# Loading data

Load data in `init`. It runs once, after DuckDB starts, and every query waits for it. If it fails, queries fail with its error and the next query tries again.

## From a file on a server

DuckDB reads Parquet, CSV and JSON files by URL:

```ts
provideDuckDB({
  init: async ({ connection }) => {
    await connection.query(`CREATE TABLE orders AS FROM 'https://example.com/orders.parquet'`);
    await connection.query(`CREATE TABLE regions AS FROM 'https://example.com/regions.csv'`);
  },
});
```

The URL must be absolute, and a server on another origin must allow yours with CORS. Parquet is the best choice for large tables: it is compressed, and it keeps column types.

::: info Extensions
DuckDB downloads its Parquet and JSON readers from `extensions.duckdb.org` when they are first needed. CSV needs no download.
:::

## From your own API

To use `HttpClient`, with its interceptors and authentication, fetch the data yourself and register it as a file. `init` runs in an injection context, so call `inject()` before the first `await`:

```ts
import { HttpClient } from '@angular/common/http';
import { inject } from '@angular/core';
import { firstValueFrom } from 'rxjs';

provideDuckDB({
  init: async ({ db, connection }) => {
    const http = inject(HttpClient);
    const json = await firstValueFrom(http.get('/api/orders', { responseType: 'text' }));

    await db.registerFileText('orders.json', json);
    await connection.query(`CREATE TABLE orders AS FROM read_json('orders.json')`);
  },
});
```

For a binary file such as Parquet, ask for an `arraybuffer` and use `db.registerFileBuffer(name, new Uint8Array(buffer))`.

## From the user

Read a file the user picks, without uploading it: see [Open a CSV file](/examples/csv-viewer).

## Loading newer data

What `init` loads is a snapshot. To refresh it, replace the table and reload the resources that read it:

```ts
await this.duckdb.query(sql`CREATE OR REPLACE TABLE orders AS FROM 'https://example.com/orders.parquet'`);
this.orders.reload();
```

## Good practice

- **Load only what the user may see.** Anyone can read every row in the page, so a `WHERE` clause is not access control.
- **Use the `connection` that `init` receives.** `DuckDB.query()` waits for `init` to finish, so calling it inside `init` waits for ever.
- **Select the columns you need**, to save memory: `CREATE TABLE orders AS SELECT id, amount FROM '…'`.
