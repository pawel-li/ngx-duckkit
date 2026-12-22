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
  // The table changes only when you change it.
  staleTime: Infinity,
}));

// After a write, run every orders query again:
queryClient.invalidateQueries({ queryKey: ['orders'] });
```

Import `sql` from `ngx-duckkit` for this, and check rows with `parseRows()` if you use a schema.

## A complete component

Pick a region, then go back to one you saw: its rows appear at once, from the cache.

<LiveExample name="tanstack-orders" />

<<< ../../apps/demo/src/app/demo/tanstack-orders.ts
