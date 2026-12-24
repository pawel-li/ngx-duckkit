---
description: Test your SQL with a real DuckDB in Vitest, without a browser.
---

# Testing

`ngx-duckkit/testing` runs your queries on a real DuckDB in Node. So your test checks the SQL itself, and not a mock of it.

It works in `ng test` with Vitest and jsdom, and in Vitest alone. There is nothing more to install.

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

## A new database for each test

Every `TestBed` gets an empty database. It loads `tables` and runs `init` for it. Nothing goes from one test to the next.

The first test in a file waits for DuckDB to start: one or two seconds, or longer on a busy CI machine. If it times out, raise Vitest's `testTimeout`. Each test after it needs about 10 ms more.

`provideDuckDBTesting()` takes [`tables`, `init` and `bigint`](/api#provide-duckdb). The other options are for the browser.

## What is different from the browser

- **DuckDB cannot read a URL.** Use `fromHttp()`, create the table in `init`, or give it the content with `registerFileText()` or `registerFileBuffer()`.
- **File names are files on your disk**, from the folder that the tests run in. `FROM 'fixtures/orders.csv'` reads a file, and `COPY … TO 'orders.csv'` writes one, which stays there.
- **Parquet and JSON need a download**, as in the browser. The first test that reads them gets the reader from `extensions.duckdb.org`, and keeps it in `~/.duckdb/extensions`. Give that test more time, and cache the folder in CI.
- **A query blocks the test while it runs**, as there is no worker. So you cannot test a worker that fails.
- **Some of the DuckDB-WASM API is missing**, such as `registerFileURL()`, `open()` and `insertArrowTable()`. The error says what to use instead.

It does not work in Vitest's browser mode. Use `provideDuckDB()` there.
