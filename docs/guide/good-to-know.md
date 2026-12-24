---
description: Limits and behaviour worth knowing before production.
---

# Good to know

## Browser only

DuckDB-WASM runs in a Web Worker. On the server (SSR), `sqlResource()` stays `idle` and holds its default value, and `DuckDB.query()` rejects; the browser runs the queries once the app has loaded there.

## One connection

The app's queries share one connection and run one at a time, so a slow query holds up the rest. Only the [SQL editor](/components/sql-editor#its-own-connection) has its own. One that is replaced while it waits never runs. One that already runs cannot be stopped: it finishes in the worker, and its result is dropped. That is so for `sqlResource()` and `DuckDB.query()`, also with a `signal`.

In the SQL editor, a newer run or [`cancel()`](/components/sql-editor#cancel) does stop a query that only reads.

## If the worker fails

When the worker fails with an uncaught error, the queries waiting for it reject with `worker-failed`, `DuckDB.status()` becomes `'error'`, and the next query starts a new worker, loads `tables` and runs `init` again. Tables made after that, uploaded files included, are gone, unless [`opfs()`](/guide/persistence) keeps them. When [tabs share the database](/guide/persistence#tabs), it fails in all of them.

## connection() is shared

A `SET`, a `USE` or a transaction on `DuckDB.connection()` applies to every query in the app. Make settings in `init`, and run a transaction on a connection of your own: `await (await duckdb.database()).connect()`, closed when you are done.

Errors on it arrive as JSON (`errors_as_json`), which `SqlQueryError` reads.

## Large results

Every row becomes an object on the main thread, so hundreds of thousands of rows can freeze the page. Aggregate in SQL, or add a `LIMIT`.

## The app is not stable until DuckDB has started

`ApplicationRef.whenStable()` waits for the first query, download included. So does the service worker's default registration: pass `registrationStrategy: 'registerImmediately'` if it should not.

## In memory

The database is rebuilt on every page load, unless you [keep it with `opfs()`](/guide/persistence). Do not put an `opfs://` path in `config` yourself: depending on its version, DuckDB-WASM loses the writes at the first reload or at the second.
