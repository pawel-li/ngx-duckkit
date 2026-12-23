---
description: Check and type rows with Zod, Valibot, ArkType or a function.
---

# Validating rows

Pass a schema from any library that implements [Standard Schema](https://standardschema.dev) (Zod 3.24 and later, Valibot, ArkType, Effect Schema and others) as the second argument. ngx-duckkit depends on none of them: install the one you use in your app.

```ts
import { z } from 'zod';

const OrderRow = z.object({
  id: z.number(),
  region: z.enum(['EMEA', 'APAC', 'Americas']),
  total_amount: z.number(),
  ordered_on: z.coerce.date(), // DATE columns arrive as epoch milliseconds
});

// Rows are checked by the schema and typed by its output: z.infer<typeof OrderRow>[]
readonly orders = sqlResource(({ sql }) => sql`SELECT * FROM orders WHERE region = ${this.region()}`, OrderRow);

// Options follow the schema
readonly paid = sqlResource(({ sql }) => sql`SELECT * FROM orders WHERE status = ${'paid'}`, OrderRow, { defaultValue: [] });

// A function works too
readonly names = sqlResource(({ sql }) => sql`SELECT name FROM customers`, (row) => String(row['name']));

// No parser: plain rows, typed SqlRow unless you pass a type argument
readonly logs = sqlResource(({ sql }) => sql`SELECT * FROM audit_logs ORDER BY created_at DESC LIMIT ${this.limit()}`);
```

When a row does not match, the resource goes into the `error` state with a `SqlRowValidationError`. Its `issues` are the schema's, its `index` is the position of the first failing row, and its message names them: `rows[1] does not match the schema: region: Invalid option: expected one of "EMEA"|"APAC"|"Americas"`. Helpers that take a failure result accept it, such as Zod's `z.prettifyError(orders.error())`. Schemas with async checks work too; the rows are ready once every check has finished.

For a schema in an NgRx SignalStore, see [NgRx store with Zod](/examples/ngrx-zod).

The schema sees each row after the conversions in [Results](/guide/results): a `DATE` is a number of epoch milliseconds, so use `z.coerce.date()` to get a `Date`, and `count(*)` is a number.

A schema without Standard Schema support works when it has a `parse` method that returns the row or throws; it is called as a method, so schemas built from classes keep working, and what it throws becomes `error()`. So does a function.

## Columns that can be NULL

SQL's `NULL` arrives as `null`, not as a missing key:

- Use `.nullable()`. `.optional()` rejects `null`.
- Coercing turns `null` into a value without an error: `z.coerce.date()` gives 1 January 1970 and `z.coerce.number()` gives 0. Write `z.coerce.date().nullable()`, which keeps `null`.
