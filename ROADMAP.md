# Roadmap and reading list

`sqlResource()` is the first building block. This file lists what could come next, and what is worth reading to build it well. Nothing here is a promise.

## Possible next building blocks

| Idea                                                                                                                                                                                          | Why                                                                                  | Read                                                                                                                                                                                   |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Data loading helpers**: declare tables from Parquet, CSV, JSON or Arrow files (`provideDuckDB({ tables: … })`), optionally fetched through `HttpClient` so interceptors and auth apply      | Loading data is the first thing every app writes in `init`                           | DuckDB-WASM [data ingestion](https://duckdb.org/docs/stable/clients/wasm/data_ingestion); [Friendly SQL](https://duckdb.org/docs/stable/sql/dialect/friendly_sql)                      |
| **`ngx-duckkit/testing`**: a secondary entry point with `provideDuckDBTesting()`, built from `src/testing/node-duckdb.ts`, so apps can test their own queries against a real DuckDB in Vitest | The hardest part of testing SQL in the browser is already solved here                | [Creating libraries](https://angular.dev/tools/libraries/creating-libraries) (secondary entry points)                                                                                  |
| **Invalidation and mutations**: run `INSERT`/`UPDATE` and reload only the resources that read the changed tables                                                                              | `resource()` is for reads; writes need their own API                                 | [Resource RFC 1](https://github.com/angular/angular/discussions/60120); [TanStack Query for Angular](https://tanstack.com/query/latest/docs/framework/angular/overview)                |
| **Query cache and deduplication**: two components asking the same query share one run                                                                                                         | Fewer queries on busy dashboards                                                     | [Mosaic](https://github.com/uwdata/mosaic) (its coordinator consolidates and caches queries); TanStack Query                                                                           |
| **Streaming and real cancellation**: `connection.send()` with Angular's `stream` loader, so large results arrive in batches, and `cancelSent()` when a query is superseded                    | Today a superseded query that is already running still runs to the end in the worker | [Resource guide](https://angular.dev/guide/signals/resource); DuckDB-WASM [query](https://duckdb.org/docs/stable/clients/wasm/query); [Arrow JS](https://arrow.apache.org/docs/js/)    |
| **Sync**: with the database kept in OPFS by `opfs()`, fetch only what changed since the last visit                                                                                            | The biggest saving in server calls: nothing to download on the second visit          | [Origin private file system](https://developer.mozilla.org/en-US/docs/Web/API/File_System_API/Origin_private_file_system)                                                              |
| **`withSqlResource()` for NgRx SignalStore**: a custom store feature exposing rows, status and a keep-previous-rows option as store members                                                   | Less boilerplate than `withProps` + `withLinkedState`                                | [Custom store features](https://ngrx.io/guide/signals/signal-store/custom-store-features); [ngrx-toolkit `withResource`](https://ngrx-toolkit.angulararchitects.io/docs/with-resource) |
| **`ng add` / Nx generator**: add the peer dependency, the asset glob for self-hosting and `provideDuckDB()` in one command                                                                    | Setup is three manual steps today                                                    | [Schematics for libraries](https://angular.dev/tools/cli/schematics-for-libraries); [Nx local generators](https://nx.dev/docs/kb/local-generators)                                     |
| **Multithreading**: DuckDB-WASM's threaded build, which needs a cross-origin isolated page                                                                                                    | Faster heavy queries                                                                 | [COOP and COEP](https://web.dev/articles/coop-coep); DuckDB-WASM [instantiation](https://duckdb.org/docs/stable/clients/wasm/instantiation)                                            |
| **SSR with data**: render with rows through `TransferState` (the resource `id` option)                                                                                                        | Today `sqlResource()` stays idle on the server, so pages render without data         | [Resource guide](https://angular.dev/guide/signals/resource)                                                                                                                           |

## Reading list

### Start here

1. [Async reactivity with resources](https://angular.dev/guide/signals/resource): the API `sqlResource()` builds on, including chaining and snapshots (new in Angular 22).
2. [Resource RFC 1: Architecture](https://github.com/angular/angular/discussions/60120) and [RFC 2: APIs](https://github.com/angular/angular/discussions/60121): why resources are for reads, how abort and status work, and the design choices behind them.
3. The source of [`httpResource`](https://github.com/angular/angular/blob/main/packages/common/http/src/resource.ts) and [`resource`](https://github.com/angular/angular/blob/main/packages/core/src/resource/resource.ts): the closest model for how a resource-based library API should look and behave.
4. DuckDB-WASM: [overview](https://duckdb.org/docs/stable/clients/wasm/overview), [instantiation](https://duckdb.org/docs/stable/clients/wasm/instantiation), [data ingestion](https://duckdb.org/docs/stable/clients/wasm/data_ingestion) and [query](https://duckdb.org/docs/stable/clients/wasm/query); then the [repository's issues](https://github.com/duckdb/duckdb-wasm), where most browser gotchas are discussed.
5. [NgRx SignalStore](https://ngrx.io/guide/signals/signal-store), [custom store features](https://ngrx.io/guide/signals/signal-store/custom-store-features) and [linked state](https://ngrx.io/guide/signals/signal-store/linked-state).

### Angular

- [Reactive data fetching with `httpResource`](https://angular.dev/guide/http/http-resource): the user-facing conventions people will expect `sqlResource()` to follow.
- [`linkedSignal`](https://angular.dev/guide/signals/linked-signal): keeping previous values while new ones load.
- [Injection context](https://angular.dev/guide/di/dependency-injection-context): where `sqlResource()` can be called, and why.
- [Creating libraries](https://angular.dev/tools/libraries/creating-libraries) and [schematics for libraries](https://angular.dev/tools/cli/schematics-for-libraries).

### DuckDB and Arrow

- [Friendly SQL](https://duckdb.org/docs/stable/sql/dialect/friendly_sql): `FROM`-first queries, `GROUP BY ALL` and other DuckDB conveniences worth showing in docs.
- DuckDB-WASM [extensions](https://duckdb.org/docs/stable/clients/wasm/extensions): what can be loaded in the browser.
- [Apache Arrow for JavaScript](https://arrow.apache.org/docs/js/): the format results arrive in; `rows.ts` converts it.

### Prior art

- [Mosaic](https://github.com/uwdata/mosaic): a DuckDB-backed framework for linked, interactive views; its query coordinator is the best reference for caching and consolidating queries.
- [Observable Framework's DuckDB client](https://observablehq.com/framework/lib/duckdb): a small, well-designed DuckDB-WASM wrapper.
- [TanStack Query for Angular](https://tanstack.com/query/latest/docs/framework/angular/overview): caching, deduplication and invalidation semantics users already know.
- [ngrx-toolkit `withResource`](https://ngrx-toolkit.angulararchitects.io/docs/with-resource): how others put resources into a SignalStore.
- NgRx [Events plugin](https://ngrx.io/guide/signals/signal-store/events): event-driven SignalStores, for apps coming from `@ngrx/store`.

### Nx and the web platform

- [Nx Release](https://nx.dev/features/manage-releases), already used here, and [local generators](https://nx.dev/docs/kb/local-generators).
- [COOP and COEP](https://web.dev/articles/coop-coep) and the [origin private file system](https://developer.mozilla.org/en-US/docs/Web/API/File_System_API/Origin_private_file_system).
