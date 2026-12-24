---
description: Keep the database in the browser after a reload, with opfs().
---

# Keeping data after a reload

By default the database is in memory, and it is gone when the page closes. `opfs()` keeps it in a file in the browser. Your tables are still there on the next visit, uploaded files too.

Press **Live** and add a note. Then reload the page, and press it again:

<Example name="guide/kept-notes" files="duckdb-2.ts" />

Everything else works as in memory: `sqlResource()`, `DuckDB.query()`, [NgRx](/guide/ngrx), [TanStack Query](/guide/tanstack-query) and the [components](/components/).

::: warning It needs DuckDB 2, a pre-release
npm installs DuckDB 1 by default. That version loses the data after a reload, so `opfs()` does not start with it. Install this version, which ngx-duckkit is tested with:

```bash
npm install @duckdb/duckdb-wasm@1.33.1-dev136.0
```

:::

## Tables load once {#tables-load-once}

With `storage`, [`tables`](/guide/loading-data) downloads only the tables that are not there yet. The next visit starts faster, and changes that people made stay.

So a new file at the same URL changes nothing for people who already have the table. To give them newer data, call [`refresh()`](/guide/loading-data#loading-newer-data). It also replaces what they changed in that table.

## `init` runs on every start {#init-runs-on-every-start}

It finds the tables from the last visit. A plain `CREATE TABLE` fails the second time, so use one of these:

- `CREATE TABLE IF NOT EXISTS` keeps the table and its rows.
- `CREATE OR REPLACE TABLE` makes a new one on every start.

A new version of your app needs one more column? Add it in `init`: `ALTER TABLE orders ADD COLUMN IF NOT EXISTS note VARCHAR`.

## When a write is kept

A write is safe when the promise of `DuckDB.query()` resolves. If the page closes in the middle of a write, DuckDB keeps all of it or nothing.

Each write goes to the file by itself, so many small writes are slow. Put them in one `INSERT`, or in [one transaction](/guide/good-to-know#connection-is-shared).

## One tab at a time

Only one tab can open the file. In a second tab, queries fail with the code `storage-in-use`. The next query tries again, so give people a button.

This example opens the same file as the notes above. So when those are running, this one has to wait:

<Example name="guide/second-tab" />

## Where it does not work

DuckDB then fails to start, with the code `storage-unsupported`. It does not go on in memory, because people would lose what they do. This happens when:

- your version of DuckDB-WASM is too old
- the page is not on HTTPS or `localhost`
- the browser gives the page no storage, as some do in private windows

## It is not a backup

- The data is in one browser, on one device.
- The browser can delete it when the disk is full. It does when people clear the site's data. `await navigator.storage.persist()` asks the browser to keep it.
- It is not encrypted. Everyone who uses this browser can read it.

Keep what must not get lost on a server too.
