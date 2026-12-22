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
import { provideDuckDB } from 'ngx-duckkit';

export const appConfig: ApplicationConfig = {
  providers: [
    provideDuckDB({
      // Runs once, before the first query.
      init: ({ connection }) => connection.query(`CREATE TABLE orders AS FROM 'https://example.com/orders.parquet'`),
    }),
  ],
};
```

Then query it from a component, a service or a store:

```ts
import { sqlResource } from 'ngx-duckkit';

@Component({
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
  readonly orders = sqlResource<Order>(({ sql }) => sql`SELECT * FROM orders WHERE amount >= ${this.minAmount()} ORDER BY amount DESC LIMIT 20`);
}
```

`sqlResource()` returns a regular Angular `ResourceRef`, so `value()`, `status()`, `error()`, `isLoading()`, `hasValue()`, `reload()`, `set()` and `destroy()` work as they do for `resource()` and `httpResource()`. When a newer query starts, the older one's result is dropped.

## When to use it

ngx-duckkit pays off when people look at the same data in many ways: dashboards, explorers, reports with filters. Each change then runs in the page, with no request to a server. In exchange, it has costs that a server query does not:

- **Start-up.** The first query waits for DuckDB: about 8 MB of WebAssembly to download, then DuckDB starting in a Web Worker and `init` loading your data. The browser caches the download; starting and `init` happen again on every page load. The [demo](https://pawel-li.github.io/ngx-duckkit/demo/) shows how long it takes.
- **Size.** Everything you load is downloaded to the browser and held in the tab's memory, which is limited, above all on phones.
- **Everything you load is visible.** Anyone can read every row you load, in DevTools or with a query of their own. Load only data the user may see in full: a `WHERE` clause in the browser is not access control.
- **Freshness.** What `init` loads is a snapshot. To show newer data, load it again and call `reload()` on the resources that read it.

If a page shows a single view of the data, or the data is large, filtered per user for permissions, or changes often, query the server instead.

## Components

For apps where people bring their own files and write their own SQL, there is an [SQL editor](https://pawel-li.github.io/ngx-duckkit/components/sql-editor), a [schema tree](https://pawel-li.github.io/ngx-duckkit/components/schema-tree) and a [file upload](https://pawel-li.github.io/ngx-duckkit/components/upload), each in a package of its own. See them [together in a workbench](https://pawel-li.github.io/ngx-duckkit/demo/).

## Documentation

| Page                                                                                                                                        | What it covers                                    |
| ------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------- |
| [Getting started](https://pawel-li.github.io/ngx-duckkit/guide/getting-started)                                                             | Install, load data, first query                   |
| [Loading data](https://pawel-li.github.io/ngx-duckkit/guide/loading-data)                                                                   | Parquet, CSV, JSON, your own API                  |
| [Writing queries](https://pawel-li.github.io/ngx-duckkit/guide/queries)                                                                     | The `sql` tag, optional filters, lists, fragments |
| [Validating rows](https://pawel-li.github.io/ngx-duckkit/guide/validation)                                                                  | Zod, Valibot, ArkType or a function               |
| [Results and types](https://pawel-li.github.io/ngx-duckkit/guide/results)                                                                   | How DuckDB types arrive, dates and time zones     |
| [Errors](https://pawel-li.github.io/ngx-duckkit/guide/errors)                                                                               | Every error and its code                          |
| [NgRx](https://pawel-li.github.io/ngx-duckkit/guide/ngrx) and [TanStack Query](https://pawel-li.github.io/ngx-duckkit/guide/tanstack-query) | Stores and caching                                |
| [Serving DuckDB yourself](https://pawel-li.github.io/ngx-duckkit/guide/self-hosting)                                                        | Your own origin, Content Security Policy          |
| [Good to know](https://pawel-li.github.io/ngx-duckkit/guide/good-to-know)                                                                   | Limits to know before production                  |
| [Examples](https://pawel-li.github.io/ngx-duckkit/examples/revenue-by-region)                                                               | Complete components, running in the page          |
| [API](https://pawel-li.github.io/ngx-duckkit/api)                                                                                           | Everything the package exports                    |

## License

MIT
