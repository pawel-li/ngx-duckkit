---
description: Limits to know about before you go to production.
---

# Good to know

## It runs only in the browser

On a server (SSR), `sqlResource()` stays `idle` with its default value, and `DuckDB.query()` fails. The queries run when the app has loaded in the browser. So a route whose resolver or guard needs DuckDB cannot render on the server: give it `RenderMode.Client` in your server routes.

Zone.js is not needed. With it, DuckDB starts and runs queries outside Angular's zone, so the worker's messages do not run change detection. `init`, table loaders and `changes` run inside.

## Queries run one at a time {#one-connection}

All queries of your app share one connection. A slow query makes the others wait.

- A query that still waits is dropped when a newer one replaces it.
- A query that already runs goes on to its end, and its result is dropped. An abort `signal` does not stop it either.

Only the [SQL editor](/components/sql-editor#its-own-connection) has a connection of its own. There you can also [cancel](/components/sql-editor#cancel) a query.

## Use your own connection for a transaction {#connection-is-shared}

`DuckDB.connection()` gives the connection that all queries share, and `exec()` runs on it too. A `BEGIN`, a `SET` or a `USE` on it changes every query in the app. So open your own, and close it at the end:

<Example name="guide/transaction" />

When a step fails, `ROLLBACK` undoes those before it, and `move()` throws the error again. Then its caller knows that nothing was saved.

This is DuckDB-WASM's own connection, so it takes plain text. To send a value, use `connection.prepare()`.

Put settings for the whole app in `init`.

When you run a query on the shared connection yourself, its errors arrive as JSON. `DuckDB.query()` turns them into a readable [`SqlQueryError`](/guide/errors#sqlqueryerror).

## If the worker fails

DuckDB runs in a Web Worker. When that crashes:

1. The queries that wait fail with the code `worker-failed`, and `DuckDB.status()` is `'error'`.
2. The next query starts a new worker, loads `tables` and runs `init` again.

Tables that you made later are gone, uploaded files too. With [`opfs()`](/guide/persistence) they stay. Those of [`tableResource()`](/guide/loading-data#picked-files) are made again. When [tabs share the database](/guide/persistence#tabs), DuckDB crashes for all of them.

## Do not load too many rows

Each row becomes an object in the page. Hundreds of thousands of them can freeze it. Add things up in SQL, or use a `LIMIT`.

## Angular waits for DuckDB

`ApplicationRef.whenStable()` waits for the first query, download included. Angular's service worker waits for the same moment, but 30 seconds at most. If it should not wait, register it with `registrationStrategy: 'registerImmediately'`.

## The data is in memory

The database is made again on every page load, unless you [keep it with `opfs()`](/guide/persistence). Do not put an `opfs://` path in `config` yourself. DuckDB-WASM can lose your data that way.
