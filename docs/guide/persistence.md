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

So a new file at the same URL changes nothing for people who already have the table. To give them newer data, call [`refresh()`](/guide/loading-data#loading-newer-data), or say how old the table may get. Both also replace what people changed in that table.

## Refreshing old tables {#max-age}

`maxAge` is how old a table may be, in milliseconds. If it is older when DuckDB starts, it loads again:

```ts
provideDuckDB({
  storage: opfs('app.db'),
  tables: {
    orders: {
      source: '/data/orders.csv',
      maxAge: 60 * 60 * 1000, // one hour
    },
  },
});
```

People see the old rows at once. The new ones follow by themselves, in every resource that uses [`table('orders')`](/guide/queries#table).

- `maxAge: 0` loads the table again on every visit.
- When the browser is offline, this waits for a connection.
- If it fails, the table stays as it is. The error goes to Angular's `ErrorHandler`, and the next visit tries again.
- It looks at the age only when DuckDB starts. For a page that stays open all day, call `refresh()` yourself.
- With [`incremental()`](/guide/loading-data#incremental), it gets only the rows that changed.

To know the age, ngx-duckkit adds a small table of its own to your database, in the schema `ngx_duckkit`.

## `init` runs on every start {#init-runs-on-every-start}

It finds the tables from the last visit. A plain `CREATE TABLE` fails the second time, so use one of these:

- `CREATE TABLE IF NOT EXISTS` keeps the table and its rows.
- `CREATE OR REPLACE TABLE` makes a new one on every start.

A new version of your app needs one more column? Add it in `init`: `ALTER TABLE orders ADD COLUMN IF NOT EXISTS note VARCHAR`.

## When a write is kept

A write is safe when the promise of `DuckDB.exec()` resolves. If the page closes in the middle of a write, DuckDB keeps all of it or nothing.

Each write goes to the file by itself, so many small writes are slow. Put them in one `INSERT`, or in [one transaction](/guide/good-to-know#connection-is-shared).

## One tab at a time

Only one tab can open the file. In a second tab, queries fail with the code `storage-in-use`. The next query tries again, so give people a button.

This example opens the same file as the notes above. So when those are running, this one has to wait:

<Example name="guide/second-tab" />

## All tabs together {#tabs}

With `shared`, all tabs of your app use the database at the same time. Press **Live**, and do the same in a second tab. A note that you add in one shows in both:

<Example name="guide/shared-notes" files="duckdb-2.ts" />

One tab runs DuckDB, and the others send it their queries. When that tab closes, another one opens the file and goes on. You do nothing for this.

- A `refresh()`, or a write with [`changes`](/guide/queries#changes) or in the [SQL editor](/components/sql-editor#changes), shows in every tab.
- For DDL run on a custom connection, call `duckdb.notifyChanged(['orders'])` (or `duckdb.notifyChanged()` for all tracked tables) so `sqlResource()`, `databaseSchema()`, and other shared tabs reload.
- `DuckDB.lastLoadedAt(table)` syncs across tabs for tables with `maxAge` or `incremental()`.
- Your `tables` load once, and not once for each tab.
- `init` runs in every tab. So do not use `CREATE OR REPLACE TABLE` in it: that replaces the table for all of them.
- A transaction, a setting or a temporary table belongs to one tab.

### When a tab closes during a write {#tab-closed}

If the tab that runs DuckDB closes, queries that read start again by themselves. A write fails with the code `tab-closed`: it may be done, or not. So write in a way that does no harm when it happens twice. Here, `id` is the primary key:

```ts
const save = () =>
  duckdb.exec(
    // The second time, it replaces the row with this `id`.
    sql`INSERT OR REPLACE INTO notes VALUES (${id}, ${body})`,
    { changes: ['notes'] },
  );

await save().catch((error) => {
  const code = isDuckkitError(error) ? error.code : undefined;
  if (code === 'tab-closed') return save();
  throw error;
});
```

What `DuckDB.database()` and `DuckDB.connection()` gave you ends with that tab too. So ask for it each time, and do not keep it.

If the host tab's worker crashes instead of closing, other tabs get `worker-failed` rather than `tab-closed`. Cross-tab change notifications wait until a write finishes, or until the writing tab closes.

### When a tab cannot get in {#storage-in-use}

Queries can still fail with `storage-in-use`:

- when another tab has an older release of your app, without `shared` or with another version of DuckDB-WASM. Ask people to close it or to load it again.
- when the tab that runs DuckDB does not answer for about 12 seconds. A phone may stop a tab in the background.

As always, the next query tries again.

## Where it does not work

DuckDB then fails to start, with the code `storage-unsupported`. It does not go on in memory, because people would lose what they do. This happens when:

- your version of DuckDB-WASM is too old
- the page is not on HTTPS or `localhost`
- the browser gives the page no storage, as some do in private windows, or when people block site data

## It is not a backup

- The data is in one browser, on one device.
- The browser can delete it when the disk is full. It does when people clear the site's data. `await navigator.storage.persist()` asks the browser to keep it.
- It is not encrypted. Everyone who uses this browser can read it.

Keep what must not get lost on a server too.
