# ngx-duckkit

Run SQL in the browser from Angular. `ngx-duckkit` puts [DuckDB-WASM](https://duckdb.org/docs/stable/clients/wasm/overview) behind Angular's Resource API: load your data once, then filter, sort and aggregate it in the page, instead of asking the server again for every view.

> **0.x:** the API may still change before 1.0.

**[Documentation](https://pawel-li.github.io/ngx-duckkit/)** · **[Live demo](https://pawel-li.github.io/ngx-duckkit/demo/)**

## Installation

```bash
ng add ngx-duckkit
```

This also installs DuckDB-WASM, and adds `provideDuckDB()` to your app. Without the Angular CLI, run `npm install ngx-duckkit @duckdb/duckdb-wasm`.

Requires Angular 22 (`^22.0.0`). It works in apps that compile with `strict`, `exactOptionalPropertyTypes` and `noUncheckedIndexedAccess`: every option also takes `undefined`, as if you had left it out. `@duckdb/duckdb-wasm` is a peer dependency, imported only when the first query runs, so it adds nothing to your initial bundle. Its WebAssembly file (about 36 MB, 8 MB gzipped) downloads on first use and is cached by the browser after that.

## Quick start

Configure the database, and load the data once:

```ts
// app.config.ts
import { ApplicationConfig } from '@angular/core';
import { provideDuckDB } from 'ngx-duckkit';

export const appConfig: ApplicationConfig = {
  providers: [
    provideDuckDB({
      // Loaded once, before the first query.
      tables: { orders: 'https://example.com/orders.parquet' },
    }),
  ],
};
```

Then query it from a component, a service or a store:

```ts
import { CurrencyPipe } from '@angular/common';
import { Component, signal } from '@angular/core';
import { sqlResource } from 'ngx-duckkit';

@Component({
  selector: 'app-orders',
  imports: [CurrencyPipe],
  template: `
    @if (orders.hasValue()) {
      @for (order of orders.value(); track order.id) {
        <p>{{ order.product }}: {{ order.amount | currency }}</p>
      }
    }
  `,
})
export class Orders {
  readonly minAmount = signal(100);

  // Runs again, in the browser, whenever minAmount changes. The value can never change the query.
  readonly orders = sqlResource<{ id: number; product: string; amount: number }>(({ sql }) => sql`SELECT * FROM orders WHERE amount >= ${this.minAmount()} ORDER BY amount DESC LIMIT 20`);
}
```

`sqlResource()` returns a `SqlResourceRef` (an Angular `ResourceRef` with an extra `safeValue()` signal that yields `defaultValue` instead of throwing after an error), as `httpResource()` does. For one row there is `sqlResource.first()`, and for a count `sqlResource.scalar()`: see [One row, or one value](https://pawel-li.github.io/ngx-duckkit/guide/queries#one-row). In a resolver, a guard, RxJS or a method of a store, `inject(DuckDB)` gives you `query()`, `exec()` and `transaction()`, which return promises. See [Outside a component](https://pawel-li.github.io/ngx-duckkit/guide/queries#outside-a-component). For pages, charts and many rows, see [Large results](https://pawel-li.github.io/ngx-duckkit/guide/results#large-results).

## Data that changes

Name a table with `table('orders')` in a query, and the query runs again by itself when that table changes:

- after `inject(DuckDB).refresh('orders')`, which [loads it again](https://pawel-li.github.io/ngx-duckkit/guide/loading-data#loading-newer-data), or gets [only the rows that changed](https://pawel-li.github.io/ngx-duckkit/guide/loading-data#incremental) (`lastLoadedAt()` and `isRefreshing()` track freshness and active refreshes)
- after a write that names it: ``exec(sql`DELETE …`, { changes: ['orders'] })``, or an atomic `transaction(async (tx) => { … }, { changes: ['orders'] })`. After writes on a custom connection, call `notifyChanged(['orders'])`. See [Writing](https://pawel-li.github.io/ngx-duckkit/guide/queries#changes)

## Queries that take long

With `{ timeout: 5000 }`, a query [fails after five seconds](https://pawel-li.github.io/ngx-duckkit/guide/queries#timeout). DuckDB cannot stop it, so it goes on, unless you call [`inject(DuckDB).restart()`](https://pawel-li.github.io/ngx-duckkit/guide/good-to-know#restart).

## Files that people pick, and rows that you have

`tableResource()` makes a table of a file for as long as the component lives, and `chain()` takes it into a query:

```ts
readonly file = signal<File | undefined>(undefined);
readonly table = tableResource(() => this.file());
readonly rows = sqlResource(({ sql, chain }) => sql`FROM ${chain(this.table)} LIMIT 100`);
```

It reads CSV, TSV, Parquet, JSON and JSON Lines, and can also hold the rows of a slow query, or [an array of objects](https://pawel-li.github.io/ngx-duckkit/guide/loading-data#app-rows) from a signal, a store or `httpResource()`. [More on files](https://pawel-li.github.io/ngx-duckkit/guide/loading-data#picked-files)

For semicolons, decimal commas, `31.12.2025` or Windows-1250, there are [typed CSV options](https://pawel-li.github.io/ngx-duckkit/guide/loading-data#csv), which also tell you which rows were wrong.

## Data that stays

`opfs('app.db')` keeps the database in the browser [after a reload](https://pawel-li.github.io/ngx-duckkit/guide/persistence), for one tab at a time, or for [all tabs together](https://pawel-li.github.io/ngx-duckkit/guide/persistence#tabs). It needs DuckDB 2, a pre-release. To take rows out, `toFile()` [saves them](https://pawel-li.github.io/ngx-duckkit/guide/results#to-file) as CSV, TSV, Parquet, JSON or JSON Lines.

## When to use it

It pays off when people look at the same data in many ways: dashboards, explorers, reports with filters. In exchange, the first query waits for the download, the data takes memory in the tab, and people can read every row you load. [More on when to use it](https://pawel-li.github.io/ngx-duckkit/guide/when-to-use).

## Components

For apps where people bring their own files and write their own SQL, there is an [SQL editor](https://pawel-li.github.io/ngx-duckkit/components/sql-editor), a [schema tree](https://pawel-li.github.io/ngx-duckkit/components/schema-tree) and a [file upload](https://pawel-li.github.io/ngx-duckkit/components/upload), each in a package of its own. See them [together in a workbench](https://pawel-li.github.io/ngx-duckkit/demo/).

## Testing

With `ngx-duckkit/testing`, your tests run their SQL [on a real DuckDB in Node](https://pawel-li.github.io/ngx-duckkit/guide/testing), or answer the queries of a component [without DuckDB](https://pawel-li.github.io/ngx-duckkit/guide/testing#without-duckdb). Neither needs a browser.

## Documentation

[Getting started](https://pawel-li.github.io/ngx-duckkit/guide/getting-started) · [Loading data](https://pawel-li.github.io/ngx-duckkit/guide/loading-data) · [Writing queries](https://pawel-li.github.io/ngx-duckkit/guide/queries) · [Results and types](https://pawel-li.github.io/ngx-duckkit/guide/results) · [Errors](https://pawel-li.github.io/ngx-duckkit/guide/errors) · [Testing](https://pawel-li.github.io/ngx-duckkit/guide/testing) · [Examples](https://pawel-li.github.io/ngx-duckkit/examples/revenue-by-region) · [Components](https://pawel-li.github.io/ngx-duckkit/components/) · [API](https://pawel-li.github.io/ngx-duckkit/api) · [Keeping data after a reload](https://pawel-li.github.io/ngx-duckkit/guide/persistence) · [Good to know before production](https://pawel-li.github.io/ngx-duckkit/guide/good-to-know)

## License

MIT
