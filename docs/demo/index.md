---
description: Filter 100,000 orders with SQL, in the page.
---

# Live demo

100,000 orders in a DuckDB table inside this page. Every filter below runs SQL in the browser, without a single request to a server.

## Orders explorer

The filters live in an NgRx SignalStore, and each change runs two queries with `sqlResource()`. [Read the store](/guide/ngrx#a-complete-store).

<LiveExample name="orders-explorer" />

## SQL playground

Query the `orders` table with any DuckDB SQL.

<LiveExample name="sql-playground" />

For smaller components with their code next to them, see the [examples](/examples/revenue-by-region).
