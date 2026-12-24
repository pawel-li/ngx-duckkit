---
description: Check and type rows with Zod, Valibot, ArkType or a function.
---

# Validating rows

`sqlResource<Order>()` trusts you: nothing checks that the rows really are orders. To be sure, pass a schema as the second argument. It checks every row, and gives the rows their type.

<Example name="guide/validate-rows" />

You need no `interface` any more. Options such as `defaultValue` come after the schema.

It works with every library that follows [Standard Schema](https://standardschema.dev): Zod 3.24 or later, Valibot, ArkType, Effect Schema and others. Install the one you like. ngx-duckkit needs none of them.

## When a row is wrong

The resource goes into the `error` state with a `SqlRowValidationError`. So wrong data never gets into your page. The error has:

- `index`: the first row that is wrong
- `issues`: what the schema found
- `message`: both, in one line
- `query`: the query that gave the row, as `{ text, params }`

To see one, press **Live** and tick the box.

## With a function

A function gets the row and returns what you want in its place:

<Example name="guide/parse-function" />

When it throws, the resource goes into the `error` state. An object with a `parse(row)` method works in the same way.

## Dates and counts

The schema sees each row [as JavaScript gets it](/guide/results):

- A `DATE` is a number. Use `z.coerce.date()` to get a `Date`.
- `count(*)` is a `number`. With the option [`bigint: 'bigint'`](/api#provide-duckdb) it is a `bigint`.

## Columns that can be NULL

An empty value in SQL arrives as `null`. The key is always there.

- Write `.nullable()`. `.optional()` does not take `null`.
- Be careful with `z.coerce`. It turns `null` into a value, with no error: a date becomes 1 January 1970, and a number becomes 0. `z.coerce.date().nullable()` keeps the `null`.

## In a store

It is the same in an NgRx SignalStore: see [NgRx store with Zod](/examples/ngrx-zod).

`DuckDB.query()` takes a schema as its second argument too: see [In a resolver](/guide/queries#resolver). For rows from a connection of your own, use [`parseRows()`](/api#other-exports).
