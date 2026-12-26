---
description: Test your SQL with a real DuckDB in Vitest, or a component without DuckDB. Neither needs a browser.
---

# Testing

`ngx-duckkit/testing` has two ways to test:

- `provideDuckDBTesting()` runs your queries on a real DuckDB in Node. So your test checks the SQL itself, and not a mock of it. Start with this one.
- [`provideDuckDBStub()`](#without-duckdb) runs no SQL: your test answers each query. Use it for what a component shows while it loads or after an error, and for rows that are hard to make.

Both work in `ng test` with Vitest and jsdom, and in Vitest alone. There is nothing more to install.

## Test a component

Use `provideDuckDBTesting()` where the app has `provideDuckDB()`. Create the tables that the test needs in `init`. `fixture.whenStable()` waits until the rows are on the page:

<Example name="testing/region-totals" files="region-totals.spec.ts region-totals.ts" />

It waits again after you change a signal that a query reads.

## Test a store or a service

There is no fixture, so wait with `ApplicationRef.whenStable()`. This tests the store from the [NgRx page](/guide/ngrx):

<Example name="guide/ngrx-store" files="ngrx-store.spec.ts ngrx-store.ts" />

To test one query, call `TestBed.inject(DuckDB).query()` and compare the rows.

## Test a table from your API

[`fromHttp()`](/guide/loading-data#from-your-own-api) works with Angular's `HttpTestingController`. The tables load with the first query, so create the component before you answer the request:

<Example name="guide/load-tables" files="load-tables.spec.ts load-tables.ts" />

Because `fromHttp()` requests `responseType: 'arraybuffer'` asynchronously after DuckDB starts:

- Wait for the request with `await vi.waitFor(() => http.expectOne(...))` rather than calling `expectOne()` synchronously.
- Flush a fresh `ArrayBuffer` copy on each request in jsdom — `textBytes()` and `jsonBytes()` from `ngx-duckkit/testing` return fresh `Uint8Array` payloads backed by a clean `ArrayBuffer`.
- Mock `HttpInterceptorFn`s that return plain JavaScript objects instead of an `ArrayBuffer` fail with Angular's `NG02806`.

## Test a file that people pick

A `File` works as in the browser, for [`tableResource()`](/guide/loading-data#picked-files) and for the [file upload](/components/upload):

<Example name="guide/picked-file" files="picked-file.spec.ts picked-file.ts" />

## A new database for each test

Every `TestBed` gets an empty database. It loads `tables` (both synchronous `() => ({ data, format })` and async loaders are accepted) and runs `init` for it. Nothing goes from one test to the next.

The first test in a file waits for DuckDB to start: cold starts in Vitest commonly hit `4–5s+` (which can trip Vitest's default `5000ms` timeout), so raise `testTimeout` when needed. Subsequent table-loading tests typically take `~400–700ms` rather than `10ms`.

`provideDuckDBTesting()` accepts the same `DuckDBOptions` as [`provideDuckDB()`](/api#provide-duckdb) — including `tables`, `init`, `bigint`, `log`, and `extensions` (a local directory checked before `~/.duckdb/extensions` for offline CI runs). Browser-only options (`bundles`, `storage`, `config`, `logger`) are accepted cleanly for sharing configs with your app and ignored in Node.

## What is different from the browser

- **DuckDB cannot read a URL.** Use `fromHttp()`, create the table in `init`, or give it the content with `registerFileText()` or `registerFileBuffer()`.
- **File names are files on your disk**, from the folder that the tests run in. `FROM 'fixtures/orders.csv'` reads a file, and `COPY … TO 'orders.csv'` writes one, which stays there.
- **Parquet and JSON need a download**, as in the browser. The first test that reads them gets the reader from `extensions.duckdb.org`, and keeps it in `~/.duckdb/extensions`. Pass `extensions: 'path/to/dir'` to read pre-downloaded `.duckdb_extension.wasm` files offline (`<dir>/<version>/<platform>/<name>` or `<dir>/<host>/<version>/<platform>/<name>`), or cache `~/.duckdb/extensions` in CI.
- **A query blocks the test while it runs**, as there is no worker. So you cannot test a worker that fails, or a `timeout`. The [stub](#stub-failures) can do both.
- **Some of the DuckDB-WASM API is missing**, such as `registerFileURL()`, `open()` and `insertArrowTable()`. The error says what to use instead.

`provideDuckDBTesting()` does not work in Vitest's browser mode. Use `provideDuckDB()` there.

## Test without DuckDB {#without-duckdb}

With `provideDuckDBStub()`, no WebAssembly and no worker starts. Each query waits until your test answers it. `DuckDBTestingController` gives you the queries, as Angular's `HttpTestingController` gives you the requests:

<Example name="testing/latest-orders" files="latest-orders.spec.ts latest-orders.ts" />

- `TestBed.tick()` has the component run its queries. Call it again after you change a signal that a query reads.
- `expectOne()` takes a part of the SQL, a regular expression, a query from the `sql` tag, or a function. White space does not count. A `sql` query matches parameters by both value and type (including `Uint8Array`), and the values are in `request.query.params`.
- `flush()` answers with rows. `error()` answers with the message of DuckDB, or with an object for the other fields of a [`SqlQueryError`](/guide/errors).
- `whenStable()` waits for every query that has no answer. So answer them first, or the test runs out of time.

A query that needs the rows of another one starts later. Wait for it with `await vi.waitFor(() => duckdb.expectOne('FROM products'))`.

### Writes, files and `refresh()` {#stub-writes}

- **A write**: `flush()` answers it. Then the queries that name one of its [`changes`](/guide/queries#changes) with `table()` run again.
- **A change from elsewhere**, such as another tab or the SQL editor: `changeTables(['orders'])` has the queries that name the table run again. Without a list, it may be any table, and all that name one do.
- **`toFile()`**: `flush()` takes what is in the file. `request.file` is its name.
- **`refresh('orders')`**: `expectRefresh('orders')` finds it, to answer it with `flush()` or `error()`.

### When DuckDB fails {#stub-failures}

`failStart()` is for when DuckDB does not start, as without a network, and `failWorker()` for when [its worker fails](/guide/good-to-know#if-the-worker-fails). Every query that waits gets the same error, and `DuckDB.status()` is `'error'`. The next query starts DuckDB again. `DuckDB.restart()` works in the same way as `failWorker()`.

For a [`timeout`](/guide/queries#timeout), answer the query with its error. Time alone does nothing here:

```ts
request.error(new DuckkitError(DUCKKIT_ERROR_CODE.QUERY_TIMEOUT, 'Too slow'));
```

DuckDB still does a write after that. If your test needs it, call `changeTables(['orders'])`.

### What it does not know {#stub-limits}

- **A mistake in your SQL passes**, and so do rows that the query would not give. Test the SQL with `provideDuckDBTesting()`.
- **It has no tables.** There is no `tables` and no `init`, and `refresh()` takes any name. So does `toFile()`, and its file has no MIME type.
- **Queries wait side by side**, and you can answer them in any order. DuckDB runs one at a time.
- **`DuckDB.status()` is `'loading'` until the first answer**, and not only while DuckDB starts.
- **Nothing downloads.** To test a progress bar, set `DuckDB.download()` with `setDownload({ loaded: 9e6, total: 36e6 })`. The first answer ends the download.
- **`queryArrow()`, `database()`, `connection()`, [`tableResource()`](/guide/loading-data#picked-files) and the queries of the [SQL editor](/components/sql-editor) fail.** So do the queries that `chain()` such a table, also one of [rows that your app has](/guide/loading-data#app-rows). A page with the editor on it still works.
