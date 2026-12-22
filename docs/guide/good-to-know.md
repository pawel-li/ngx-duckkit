---
description: Limits and behaviour worth knowing before production.
---

# Good to know

## Browser only

DuckDB-WASM runs in a Web Worker. On the server (SSR), `sqlResource()` stays `idle` and holds its default value, and `DuckDB.query()` rejects; the browser runs the queries once the app has loaded there.

## One connection

All queries share one connection and run one at a time in the worker. A superseded query that is still waiting for its turn never runs. One that is already running is abandoned, not cancelled: it finishes in the worker and its result is dropped.

## If the worker fails

When the worker fails with an uncaught error, the queries waiting for it reject with `worker-failed`, `DuckDB.status()` becomes `'error'`, and the next query starts a new worker and runs `init` again. Tables made after `init` are gone.

## connection() is shared

`DuckDB.connection()` is the connection every query runs on. What you run on it applies to every query: a `SET`, a `USE`, and above all a transaction, since queries from resources run inside it until you commit. It also reports errors as JSON, which `SqlQueryError` reads (see [Errors](/guide/errors)). Make settings in `init`, and write inside a transaction on a connection of your own: `await (await duckdb.database()).connect()`, closed when you are done.

## Large results

Every row of a result becomes an object on the main thread, so a query that returns hundreds of thousands of rows can freeze the page. Aggregate in SQL, and add a `LIMIT` to queries whose size you don't control.

## The app is not stable until DuckDB has started

Angular counts a loading resource as pending work, so `ApplicationRef.whenStable()` waits for the first query, DuckDB's download and `init` included, and so does anything that waits for it. The service worker's default registration strategy, `registerWhenStable:30000`, is one: pass `registrationStrategy: 'registerImmediately'` to `provideServiceWorker()` if it should not wait.

## In memory

The database is rebuilt on every page load. Do not count on a file in the browser's private storage (OPFS) to keep it: with `@duckdb/duckdb-wasm` 1.33.1-dev57.0, a database opened with an `opfs://` path in `config` accepts writes, but they are gone after a reload.
