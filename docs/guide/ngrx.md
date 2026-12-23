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

To keep the previous rows on screen while a new query loads, pass [`keepPrevious: true`](/guide/queries#keep-previous), as the store below does.

## Checking rows with Zod

Pass a schema as the second argument, as in any `sqlResource()`. It checks each row and gives the store its row type:

```ts
const OrderRow = z.object({ id: z.number(), region: z.string(), amount: z.number() });

export const CheckedOrdersStore = signalStore(
  withState({ region: 'EMEA' }),
  withProps(({ region }) => ({
    orders: sqlResource(({ sql }) => sql`SELECT id, region, amount FROM orders WHERE region = ${region()}`, OrderRow),
  })),
);
```

[NgRx store with Zod](/examples/ngrx-zod) runs one, and shows what a row that does not match gives.

## A complete store

The store behind the [live demo](/demo/): filters in state, two queries that share one `WHERE` clause, and the previous rows kept on screen while new ones load.

<LiveExample name="orders-explorer" />

<<< ../../apps/demo/src/app/demo/orders.store.ts
