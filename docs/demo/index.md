---
description: Drop in your files and query them with SQL, or filter 100,000 orders, in the page.
---

# Live demo

Everything on this page runs in your browser. No request goes to a server after DuckDB has loaded.

## SQL workbench

Drop a CSV, Parquet or JSON file, look through the tables, and query them. It is made of the [component packages](/components/), in under 500 lines of [code](https://github.com/pawel-li/ngx-duckkit/tree/main/apps/workbench/src/app). Change **Style** to see what the same components can look like.

<WorkbenchFrame />

## Orders explorer

The filters live in an NgRx SignalStore, and each change runs two queries over 100,000 orders with `sqlResource()`. [Read the store](/guide/ngrx#a-complete-store).

<LiveExample name="orders-explorer" />

For smaller components with their code next to them, see the [examples](/examples/revenue-by-region).
