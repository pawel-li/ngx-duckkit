---
description: Use sqlResource() in a SignalStore or with @ngrx/store.
---

# NgRx

`sqlResource()` is a plain Angular resource, so it needs no adapter. In a SignalStore, create it in `withProps()`, which runs in an injection context; it reads store state like any other signal:

```ts
export const OrdersStore = signalStore(
  withState({ region: 'EMEA' }),
  withProps(({ region }) => ({
    orders: sqlResource<Order>(({ sql }) => sql`SELECT * FROM orders WHERE region = ${region()}`),
  })),
  withMethods((store) => ({
    setRegion: (region: string) => patchState(store, { region }),
  })),
);
```

With `@ngrx/store`, feed `store.selectSignal(selector)` into the query, or call `inject(DuckDB).query()` from an effect. Rows can go into store state as they are.

To keep the previous rows on screen while a new query loads, the demo uses a `linkedSignal` in `withLinkedState()`. `extendResource(…, withPreviousValueOnLoading())` from `@ngrx/signals/resource` works too, but read its `value()` directly: in `@ngrx/signals` 22.0.1, a `computed()` over it stops updating once a reload has happened, whichever resource it wraps.

## A complete store

The store behind the [live demo](/demo/): filters in state, two queries that share one `WHERE` clause, and the previous rows kept on screen while new ones load.

<LiveExample name="orders-explorer" />

<<< ../../apps/demo/src/app/demo/orders.store.ts
