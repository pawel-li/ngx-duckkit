---
description: Keep the database in the browser after a reload, with opfs().
---

# Keeping data after a reload

By default the database is in memory, and gone when the page closes. `opfs()` keeps it in a file in the browser's private storage (the [origin private file system](https://developer.mozilla.org/en-US/docs/Web/API/File_System_API/Origin_private_file_system)), so tables, uploaded files included, are there on the next visit.

::: warning It needs DuckDB 2, a pre-release
The version of `@duckdb/duckdb-wasm` that npm installs by default takes the writes and loses them after a reload, so `opfs()` refuses to start with it. Install one with DuckDB 2. ngx-duckkit, [`ngx-duckkit/testing`](/guide/testing) included, is tested with this one:

```bash
npm install @duckdb/duckdb-wasm@1.33.1-dev136.0
```

:::

```ts
import { opfs, provideDuckDB } from 'ngx-duckkit';

provideDuckDB({
  storage: opfs('app.db'),
  init: ({ connection }) => connection.query('CREATE TABLE IF NOT EXISTS notes (id INTEGER, text VARCHAR)'),
});
```

Nothing else changes: `sqlResource()`, `DuckDB.query()`, [NgRx](/guide/ngrx), [TanStack Query](/guide/tanstack-query) and the [components](/components/) work as they do in memory. An app that does not import `opfs` does not get its code.

## tables load once

[`tables`](/guide/loading-data) downloads only the tables that are not there yet, so the next visit starts without them, and changes that people made stay:

```ts
provideDuckDB({
  storage: opfs('app.db'),
  tables: { orders: 'https://example.com/orders.parquet' },
});
```

A new file at that URL, or another URL, changes nothing for people who have the table. For newer data, call [`DuckDB.refresh()`](/guide/loading-data#loading-newer-data), which also replaces what people changed in that table, or say how old it may get.

## Refreshing old tables {#max-age}

With `maxAge`, in milliseconds, a table that is older when DuckDB starts is refreshed at once:

```ts
provideDuckDB({
  storage: opfs('app.db'),
  tables: {
    orders: {
      source: 'https://example.com/orders.parquet',
      maxAge: 60 * 60 * 1000, // an hour
    },
  },
});
```

People see the rows that they have right away, and the new ones when they are there, in each resource that names the table with [`table()`](/guide/queries#table). `maxAge: 0` refreshes on every visit.

- Without a connection, it waits until there is one.
- If the refresh fails, the table stays as it is, the error goes to Angular's `ErrorHandler`, and the next visit tries again.
- It looks at the age only when DuckDB starts. For a page that stays open, call `refresh()` as often as you need.
- Together with [`incremental`](/guide/loading-data#incremental), it gets only the rows that changed.

To know the age, ngx-duckkit keeps a small table of its own in the database, in the schema `ngx_duckkit`. It is there only if a table has `maxAge` or `incremental`.

## init runs on every start

It finds the tables of the last visit, so a plain `CREATE TABLE` fails the second time: use `CREATE TABLE IF NOT EXISTS`. `CREATE OR REPLACE TABLE` makes the table again on every start.

When a new version of your app needs other columns, change the table that is there, for example with `ALTER TABLE orders ADD COLUMN IF NOT EXISTS note VARCHAR`.

## When a write is kept

Once the promise of `DuckDB.query()` resolves, the write is in the file. A page that closes in the middle of a write keeps all of that write, or nothing of it.

Each write goes to the file by itself, so many small ones are slower than in memory. Put them in one `INSERT`, or in one transaction on [a connection of your own](/guide/good-to-know#connection-is-shared).

## Several tabs {#tabs}

Only one tab at a time can have the file open. With `shared`, all tabs of the app use the database together:

```ts
provideDuckDB({
  storage: opfs('app.db', { shared: true }),
});
```

One tab runs DuckDB, and the queries of the others go to it. When that tab closes, the next one that needs DuckDB opens the file, with everything that was written. You need not do anything for it.

- What `refresh()` and queries with [`changes`](/guide/queries#changes) change shows in every tab, in each resource that names the table with [`table()`](/guide/queries#table).
- `tables` load once, however many tabs open, and one tab at a time refreshes a table.
- `init` runs in each tab, one after another. Write it for a database that others use already: a `CREATE OR REPLACE TABLE` would replace the table for all of them.
- Settings, temporary tables and transactions are those of one tab.

### When the tab that runs DuckDB closes {#tab-closed}

Queries that only read run again on the next DuckDB, so they only take longer. A write that was under way fails with the code `tab-closed`: it may be done or not. Look before you repeat it, or write it so that twice does no harm, as here with a primary key:

```ts
const note = { id: crypto.randomUUID(), text };
const save = () => duckdb.query(sql`INSERT OR REPLACE INTO notes VALUES (${note.id}, ${note.text})`, { changes: ['notes'] });

await save().catch((error) => {
  if (isDuckkitError(error) && error.code === 'tab-closed') return save();
  throw error;
});
```

What `DuckDB.database()` and `DuckDB.connection()` gave ends with that tab too. Ask for it each time, rather than keep it.

### When a tab cannot get in {#storage-in-use}

Queries fail with the code `storage-in-use`:

- without `shared`, in every tab but the first,
- with it, while another tab has a different version of DuckDB-WASM, or a release of your app without `shared`,
- with it, after about 12 seconds, when the tab that runs DuckDB does not answer. A phone may stop one that is in the background.

The next query tries again, so offer a button for it:

```ts
const error = duckdb.error();
if (error?.code === 'storage-in-use') {
  notice.set('The app is open in another tab. Close it there, then try again.');
}
```

## Where it does not work

DuckDB fails to start with the code `storage-unsupported`, rather than go on in memory and lose what people do, when:

- the version of DuckDB-WASM is too old,
- the page is not on HTTPS or `localhost`,
- the browser gives the page no private storage, as some do in private windows.

## It is not a backup

The data is in one browser on one device. The browser may delete it when the disk is full, and does when people clear the site's data. Ask it not to with `await navigator.storage.persist()`, and keep what must not be lost on a server too.

Anyone who uses the browser can read the file. It is not encrypted.
