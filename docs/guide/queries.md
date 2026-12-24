---
description: Filter, sort and write with SQL that follows your signals.
---

# Writing queries

`sqlResource()` takes a function that returns SQL. When a signal in it changes, the query runs again.

<Example name="guide/by-region" />

You get Angular's own `ResourceRef`, with the members that you know from `httpResource()`: `value()`, `status()`, `error()`, `isLoading()`, `hasValue()`, `reload()`, `set()` and `destroy()`.

- Call it in a field of your class, in a constructor, or anywhere with an `injector` option.
- It runs only when the SQL or one of its values is different from last time.
- When a newer query starts, the result of the older one is thrown away.

## Values are safe {#the-sql-tag}

Put a value in with `${…}`. The `sql` tag sends it to DuckDB apart from the text, as a parameter. So nobody can change your query with what they type:

<Example name="guide/sql-tag" />

| You write                       | DuckDB gets                                                                        |
| ------------------------------- | ---------------------------------------------------------------------------------- |
| a string, number or boolean     | the same value                                                                     |
| a `bigint`                      | a number, or text when it is too large for one                                     |
| `null`, `undefined` or `NaN`    | `NULL`                                                                             |
| a list, as in `id IN ${[1, 2]}` | one parameter for each item; for an empty list, `IN` finds nothing                 |
| a `Date`                        | its moment in UTC: see [Dates and time zones](/guide/results#dates-and-time-zones) |
| another `` sql`…` ``            | its text and its values, as a part of the query                                    |
| `sqlIdentifier('orders')`       | a name in quotes: see [below](#names-of-tables-and-columns)                        |

`Infinity` works for `FLOAT` and `DOUBLE` columns only. Backslashes stay as you write them, so `'\d+'` works in a regular expression.

## Optional filters

Use `` sql`…` `` for the part that can be missing, and an empty one when it is:

<Example name="guide/optional-filters" />

## Names of tables and columns {#names-of-tables-and-columns}

`${…}` is for values. A column or table name is not a value, so put it in with `sqlIdentifier()`. It adds the quotes:

<Example name="guide/sort-by" />

For a table in another schema, give each part: `sqlIdentifier('main', 'orders')`.

## Keeping the last rows while loading {#keep-previous}

While a new query runs, `value()` goes back to `defaultValue`, so a list is empty for a moment. With `keepPrevious: true` it keeps the last rows until the new ones arrive. Here both run the same slow query:

<Example name="guide/keep-previous" />

`status()` is still `loading`, so you can make the old rows lighter with `isLoading()`, as above.

::: details When exactly does it keep them?

- The first load has no rows to keep, so it gives `defaultValue`.
- When the function returns `undefined`, the rows are forgotten.
- After an error, `value()` throws, as without the option. The next load shows the last good rows again.
- Rows that you put in with `set()` or `update()` count too.

:::

## Waiting for a value

Return `undefined`, and nothing runs. The resource is `idle` until there is a query:

<Example name="guide/wait-for-value" />

## Using the result of another resource

`chain()` waits for another resource and gives its value. Here the region comes from a user that Angular loads first:

<Example name="guide/chain" />

## Following a table {#table}

`table()` gives the name of a table in quotes. It also runs the query again when that table changes: after [`refresh()`](/guide/loading-data#loading-newer-data), and after a [write that names it](#changes).

<Example name="guide/newer-data" />

## Writing {#changes}

A resource is for reading. To write, inject `DuckDB`, and say in `changes` which tables you change. Every resource that [follows one of them](#table) then runs again by itself, anywhere in your app:

<Example name="guide/remove" />

- This works for any table, also for one from `init` or from a file that the user picked.
- If the write fails, nothing runs again.
- Without `changes`, resources keep their old rows, because DuckDB does not say which tables a query changed. Then call `reload()` on each of them.

`exec()` gives a promise, which resolves when DuckDB is done. It fails with one of the [errors](/guide/errors). Here you import `sql` from `ngx-duckkit`.

### Several statements {#several-statements}

`exec()` also takes a text with several statements, separated by `;`. They run one after the other, but not as one transaction:

- When one fails, DuckDB keeps what those before it did, and does not run those after it. Resources that follow `changes` run again then too.
- With a syntax error anywhere, it runs none of them.
- They cannot have values: DuckDB takes those for one statement at a time. With a `${…}` in the text, `exec()` fails, and runs nothing.
- Do not write `BEGIN` in it. When a statement fails, the transaction stays open, and every later query of your app is in it. For all or nothing, use [a connection of your own](/guide/good-to-know#connection-is-shared).

## Outside a component {#outside-a-component}

For a route, a stream or a store, `DuckDB` gives you promises:

- `query()` runs a query once, and gives its rows.
- `exec()` runs a write, and gives nothing.

Get `DuckDB` with `inject()`, like any other service. From then on you can call both anywhere, also after an `await`.

### In a resolver {#resolver}

A [schema](/guide/validation) after the query checks the rows and gives them their type, as in `sqlResource()`:

<Example name="guide/resolver" />

- The route opens when the rows are there. The first time, that includes the download of DuckDB.
- When the query fails, or a row is wrong, so does the navigation.
- You need no schema. Then say what a row is: `query<Order>(…)`.

### In a guard {#guard}

<Example name="guide/guard" />

This only decides what people see, and protects nothing. All rows of the table are in their browser already.

### With RxJS {#rxjs}

`switchMap()` drops the older query when a newer one comes. Abort its `signal` then, so that DuckDB does not run it for nothing:

<Example name="guide/switch-map" />

- A query that runs already [goes on to its end](/guide/good-to-know#one-connection), and the newer one waits for it.
- An error ends the stream. To go on after one, add `catchError()` after `from(rows)`, inside `switchMap()`.
- For rows on a page, `sqlResource()` does all this for you. See [Search with pages](/examples/order-search).

### In a store {#store}

Write in a method of an [NgRx SignalStore](/guide/ngrx). The list in the store follows the table, so it shows the new task:

<Example name="guide/store-write" />

## One filter for several queries

Write a function that takes the `sql` tag and returns the part they share. See [Shared filters](/examples/revenue-by-region).
