---
description: Test your SQL against a real DuckDB in Vitest, with no browser.
---

# Testing

`ngx-duckkit/testing` runs your queries on a real DuckDB in Node, so a unit test checks the SQL itself and not a mock of it. It is the same engine as in the browser, without the Web Worker. It works in `ng test` with Vitest and jsdom, and in Vitest by itself.

There is nothing more to install. Use `provideDuckDBTesting()` where the app has `provideDuckDB()`, and create the tables that the test needs in `init`:

<<< ../../apps/demo/src/app/testing/region-totals.spec.ts

This is the component it tests:

<<< ../../apps/demo/src/app/testing/region-totals.ts

`fixture.whenStable()` waits until DuckDB has started, the queries have run and the template shows their rows. It waits again after you change a signal that a query reads.

## Options

`provideDuckDBTesting()` takes [`tables`, `init` and `bigint`](/api#provide-duckdb), which work as in `provideDuckDB()`. The other options concern the browser.

## A database for each test

Every `TestBed` gets an empty database with the default settings, and loads `tables` and runs `init` for it. Tables, settings and registered files do not pass from one test to the next. TestBed shuts the database down after each test, and later calls on it reject.

The first test in a file waits about half a second for DuckDB to start, or some seconds on a busy CI machine: if it times out, raise Vitest's `testTimeout`. The next ones use the same engine with a new database, which takes about 10 ms. Tests that need two databases at once, for two injectors, start a second engine.

## A store or a service

Without a component, wait with `ApplicationRef.whenStable()`:

::: code-group

<<< ../../apps/demo/src/app/testing/orders.store.spec.ts

<<< ../../apps/demo/src/app/testing/orders.store.ts

:::

To check a query alone, call `TestBed.inject(DuckDB).query()` and compare the rows it returns.

## Loading from an API

Tables that load with [`fromHttp()`](/guide/loading-data#from-your-own-api) work with Angular's `HttpTestingController`. Start a query first, as they load only then:

<<< ../../apps/demo/src/app/testing/http.spec.ts

## What differs from the browser

- **DuckDB cannot read a URL.** `FROM 'https://…'` fails with `No files found`, and so does a URL in `tables`. Use `fromHttp()`, create the table in the test's `init`, or register the content with `registerFileText()` or `registerFileBuffer()`.
- **File names are files on your disk**, relative to the folder the tests run from. `FROM 'fixtures/orders.csv'` reads a fixture, and `COPY … TO 'orders.csv'` writes a real file, which stays there after the test.
- **Parquet and JSON need a download**, as in the browser. The first test that reads them fetches the reader from `extensions.duckdb.org` and keeps it in `~/.duckdb/extensions`, so later runs work offline. Give that first test a longer timeout, and cache the folder in CI. Without a network, and without the file, the query fails with an error that says so. CSV needs no download.
- **Queries block the test while they run**, as there is no worker. A failing worker cannot be tested here.
- **Some of the DuckDB-WASM API is missing**, such as `registerFileURL()`, `open()` and `insertArrowTable()`. Calling it gives an error that says what to use instead.

It does not run in Vitest's browser mode. There, use `provideDuckDB()`.
