---
description: An NgRx SignalStore that checks its rows with a Zod schema.
---

# NgRx store with Zod

This SignalStore checks every row with a [Zod](https://zod.dev) schema. Tick the box to see what happens when a row is wrong.

<Example name="examples/ngrx-zod" live />

It needs two more packages:

```bash
npm install @ngrx/signals zod
```

## How it works

- There is no `interface Order`. The rows get their type from the schema. `ordered_on` is a `Date`, because the schema makes it one.
- One wrong row is enough: the resource goes into the `error` state, and no wrong data gets into the page.
- `Region` also checks the text that comes from the page. So the state only has regions that exist.
- A `Date` is not plain data. If your state must be plain, use `z.number()` and format the date in the template.
