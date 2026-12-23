# ngx-duckkit

Run SQL in the browser from Angular. `ngx-duckkit` puts [DuckDB-WASM](https://duckdb.org/docs/stable/clients/wasm/overview) behind Angular's Resource API: load your data once, then filter, sort and aggregate it in the page, instead of asking the server again for every view.

> **0.x:** the API may still change before 1.0.

**[Documentation](https://pawel-li.github.io/ngx-duckkit/)** · **[Live demo](https://pawel-li.github.io/ngx-duckkit/demo/)**

## Installation

```bash
npm install ngx-duckkit @duckdb/duckdb-wasm
```

Requires Angular 22. `@duckdb/duckdb-wasm` is a peer dependency, imported only when the first query runs, so it adds nothing to your initial bundle. Its WebAssembly file (about 36 MB, 8 MB gzipped) downloads on first use and is cached by the browser after that.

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

  // Runs again, in the browser, whenever minAmount changes. The value is a bound parameter.
  readonly orders = sqlResource<{ id: number; product: string; amount: number }>(({ sql }) => sql`SELECT * FROM orders WHERE amount >= ${this.minAmount()} ORDER BY amount DESC LIMIT 20`);
}
```

`sqlResource()` returns a regular Angular `ResourceRef`, as `httpResource()` does.

For newer data, `inject(DuckDB).refresh('orders')` loads the table again. Queries that name it with `table('orders')` then run again by themselves: see [Loading newer data](https://pawel-li.github.io/ngx-duckkit/guide/loading-data#loading-newer-data).

## When to use it

It pays off when people look at the same data in many ways: dashboards, explorers, reports with filters. In exchange, the first query waits for the download, the data takes memory in the tab, and people can read every row you load. [More on when to use it](https://pawel-li.github.io/ngx-duckkit/guide/when-to-use).

## Components

For apps where people bring their own files and write their own SQL, there is an [SQL editor](https://pawel-li.github.io/ngx-duckkit/components/sql-editor), a [schema tree](https://pawel-li.github.io/ngx-duckkit/components/schema-tree) and a [file upload](https://pawel-li.github.io/ngx-duckkit/components/upload), each in a package of its own. See them [together in a workbench](https://pawel-li.github.io/ngx-duckkit/demo/).

## Documentation

[Getting started](https://pawel-li.github.io/ngx-duckkit/guide/getting-started) · [Writing queries](https://pawel-li.github.io/ngx-duckkit/guide/queries) · [Results and types](https://pawel-li.github.io/ngx-duckkit/guide/results) · [Errors](https://pawel-li.github.io/ngx-duckkit/guide/errors) · [Testing](https://pawel-li.github.io/ngx-duckkit/guide/testing) · [Examples](https://pawel-li.github.io/ngx-duckkit/examples/revenue-by-region) · [API](https://pawel-li.github.io/ngx-duckkit/api) · [Keeping data after a reload](https://pawel-li.github.io/ngx-duckkit/guide/persistence) · [Good to know before production](https://pawel-li.github.io/ngx-duckkit/guide/good-to-know)

## License

MIT
