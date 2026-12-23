---
description: Install ngx-duckkit and run a first query.
---

# Getting started

ngx-duckkit runs [DuckDB](https://duckdb.org), a fast analytical database, inside the browser, and gives Angular components its results as a resource. It needs Angular 22.

::: warning 0.x
The API may still change before 1.0.
:::

## Install

```bash
ng add ngx-duckkit
```

This adds DuckDB-WASM to your dependencies and `provideDuckDB()` to the app. With `--self-host`, your app also [serves DuckDB's files itself](/guide/self-hosting). Without the Angular CLI, do the same by hand:

```bash
npm install ngx-duckkit @duckdb/duckdb-wasm
```

DuckDB is imported when the first query runs, so it adds nothing to your initial bundle. Its WebAssembly file (about 36 MB, 8 MB gzipped) downloads then, and the browser caches it.

## Provide the database

`init` runs once, before the first query. Create your tables there:

```ts
// app.config.ts
import { ApplicationConfig } from '@angular/core';
import { provideDuckDB } from 'ngx-duckkit';

export const appConfig: ApplicationConfig = {
  providers: [
    provideDuckDB({
      init: ({ connection }) =>
        connection.query(`
          CREATE TABLE orders AS
          SELECT i AS id, 'Order ' || i AS product, i * 10 AS amount
          FROM range(1, 101) t(i)`),
    }),
  ],
};
```

This makes 100 sample rows, so you can try it without a file. For your own data, give the table's name and its file instead:

```ts
provideDuckDB({
  tables: { orders: 'https://example.com/orders.parquet' },
});
```

[Loading data](/guide/loading-data) shows the rest, such as an API behind `HttpClient`.

## Query it

```ts
// orders.ts
import { Component, signal } from '@angular/core';
import { sqlResource } from 'ngx-duckkit';

interface Order {
  id: number;
  product: string;
  amount: number;
}

@Component({
  selector: 'app-orders',
  template: `
    <input type="range" max="1000" [value]="minAmount()" #min (input)="minAmount.set(min.valueAsNumber)" />

    @if (orders.hasValue()) {
      @for (order of orders.value(); track order.id) {
        <p>{{ order.product }}: {{ order.amount }}</p>
      }
    } @else if (orders.error()) {
      <p>{{ orders.error()?.message }}</p>
    } @else {
      <p>Loading…</p>
    }
  `,
})
export class Orders {
  readonly minAmount = signal(500);

  readonly orders = sqlResource<Order>(({ sql }) => sql`SELECT * FROM orders WHERE amount >= ${this.minAmount()} ORDER BY amount LIMIT 20`);
}
```

Move the slider: the query reads `minAmount()`, so it runs again, in the page, with no request to a server.

## Next

- [When to use it](/guide/when-to-use): what it is good at, and what it costs.
- [Writing queries](/guide/queries): lists, optional filters and fragments.
- [Examples](/examples/revenue-by-region): complete components, each running next to its code.
- [Live demo](/demo/): filter 100,000 orders, or query them with your own SQL.
