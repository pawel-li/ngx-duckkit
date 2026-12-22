---
description: An NgRx SignalStore whose rows are checked and typed by a Zod schema.
---

# NgRx store with Zod

A SignalStore that checks every row with a [Zod](https://zod.dev) schema. Tick the box to see what a row that does not match gives.

<LiveExample name="ngrx-zod" />

Install both next to ngx-duckkit:

```bash
npm install @ngrx/signals zod
```

## The code

<<< ../../apps/demo/src/app/examples/ngrx-zod.ts

## What to notice

- There is no `interface Order`: the schema, passed as the second argument, gives the rows their type. `ordered_on` is a `Date`, because the schema turns it into one.
- One row that does not match puts the whole resource in the `error` state, so wrong data never reaches the page.
- `Region` also checks what comes from the page, so the state only ever holds a known region.
- A `Date` is not plain data. To copy the rows into store state that must be serialisable, use `z.number()` for dates and format them in the template.
