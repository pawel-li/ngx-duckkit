---
description: Query your own files with SQL, or filter 100,000 orders, in the page.
---

# Live demo

All of this runs in your browser. Your files do not leave it.

## SQL workbench

Drop a CSV, Parquet or JSON file, look at its columns, and query it. Change **Style** to see how different the same components can look.

<Example app="workbench" name="workbench" files="workbench.html workbench.ts results-table.ts tabs.ts looks.ts seed.ts" live />

It is made with the three [component packages](/components/).

## Orders explorer

Each change runs two queries over 100,000 orders. The filters are in an [NgRx store](/guide/ngrx#a-complete-store).

<Example name="demo/orders-explorer" files="orders-explorer.html orders-explorer.ts orders.store.ts" live />

Do you want something smaller to start with? See the [examples](/examples/revenue-by-region).
