---
description: Cache query results and share them between components.
---

# TanStack Query

`sqlResource()` has no cache: each one runs its own query, so two components with the same query run it twice, and coming back to a page runs it again. For results cached by key, shared between components and fetched again after a write, use `DuckDB.query()` as the query function of [TanStack Query](https://tanstack.com/query/latest/docs/framework/angular/overview)'s `injectQuery()`:

```ts
readonly #duckdb = inject(DuckDB);
readonly region = signal('EMEA');

readonly orders = injectQuery(() => ({
  queryKey: ['orders', this.region()] as const,
  queryFn: ({ queryKey: [, region], signal }) =>
    this.#duckdb.query<Order>(sql`SELECT * FROM orders WHERE region = ${region}`, { signal }),
  // DuckDB runs in the page, not on a server.
  networkMode: 'always',
  retry: false,
  // The table changes only when you change it.
  staleTime: Infinity,
}));

// After a write, run every orders query again:
queryClient.invalidateQueries({ queryKey: ['orders'] });
```

TanStack Query is made for requests to a server, so set these for DuckDB, per query or in the `QueryClient`'s `defaultOptions`:

- `networkMode: 'always'`: otherwise queries wait for a connection while the browser is offline.
- `retry: false`: otherwise a mistake in the SQL shows only after three more tries, about 7 seconds.

A query key cannot hold a `bigint`: use `String(id)` in the key.

Import `sql` from `ngx-duckkit` for this, and check rows with `parseRows()` if you use a schema.

## Loading newer data

[`DuckDB.refresh()`](/guide/loading-data#loading-newer-data) replaces a table with a new copy from its source. TanStack Query does not see that, nor the [`changes`](/guide/queries#changes) of a write, so invalidate the queries that read the table:

```ts
readonly refreshOrders = injectMutation(() => ({
  mutationFn: () => this.#duckdb.refresh('orders'),
  onSuccess: () => this.#queryClient.invalidateQueries({ queryKey: ['orders'] }),
}));
```

If it fails, the table and the cached rows stay as they were, and `refreshOrders.error()` says why.

Offline, a mutation waits for a connection, which suits a download. When the table's loader reads local data, set `networkMode: 'always'` here too.

## A complete component

Pick a region, then go back to one you saw: its rows appear at once, from the cache.

<LiveExample name="tanstack-orders" />

<<< ../../apps/demo/src/app/demo/tanstack-orders.ts
