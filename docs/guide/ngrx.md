---
description: Use sqlResource() in a SignalStore or with @ngrx/store.
---

# NgRx

`sqlResource()` is a normal Angular resource, so NgRx needs no adapter.

## In a SignalStore

Create it in `withProps()`. It reads the state of the store like any other signal:

<Example name="guide/ngrx-store" />

To check the rows with a schema, pass it as the second argument, as in any `sqlResource()`. [NgRx store with Zod](/examples/ngrx-zod) shows it.

To write in a method of the store, use `DuckDB.exec()`: see [In a store](/guide/queries#store).

## A complete store {#a-complete-store}

This is the store behind the [live demo](/demo/). Three filters are in the state. Two queries share one `WHERE`, and wait until the user stops moving the slider or typing:

<Example name="demo/orders-explorer" files="orders.store.ts orders-explorer.html orders-explorer.ts" />

## With @ngrx/store

- In a component: read the state with `store.selectSignal(selector)`, and use that signal in your query.
- In an effect: call `inject(DuckDB).query()`. With `switchMap()`, [abort the older query](/guide/queries#rxjs).

Rows are plain objects, so they can go into the state as they are.
