---
description: Cache the results of your queries, and share them between components.
---

# TanStack Query

`sqlResource()` has no cache. Two components with the same query run it twice, and so does coming back to a page.

Do you want to keep results, and share them? Then use `DuckDB.query()` as the query function of [TanStack Query](https://tanstack.com/query/latest/docs/framework/angular/overview). Press **Live**, choose a region, then go back to one you saw. Its rows come from the cache, with the same time as before:

<Example name="guide/tanstack-query" />

## Set these for DuckDB

TanStack Query is made for requests to a server. DuckDB is in the page, so change two things, in each query or in the `defaultOptions` of your `QueryClient`:

- `networkMode: 'always'`. If you leave it out, queries wait while the browser is offline.
- `retry: false`. If you leave it out, a mistake in your SQL shows only after three more tries, about 7 seconds.

## Loading newer data

TanStack Query does not know when [`refresh()`](/guide/loading-data#loading-newer-data) or a [write](/guide/queries#changes) has changed a table. So say which queries to run again:

<Example name="guide/tanstack-refresh" />

- If the refresh fails, the table and the rows in the cache stay as they were. `refreshOrders.error()` says why.
- While the browser is offline, a mutation waits, which is right for a download. Does your table not come from the network? Then set `networkMode: 'always'` here too.

## Good to know

- Import `sql` from `ngx-duckkit`.
- A query key cannot hold a `bigint`. Use `String(id)` in the key.
- To check rows with a [schema](/guide/validation), give it to `DuckDB.query()` after the SQL. The options with the `signal` then come third.
