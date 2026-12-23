---
description: Write queries that react to signals and bind their values.
---

# Writing queries

`sqlResource()` takes a function that builds a query with the `sql` tag. When a signal it reads changes, the query runs again, if its SQL or one of its values is different.

```ts
readonly orders = sqlResource<Order>(
  ({ sql }) => sql`SELECT * FROM orders WHERE region = ${this.region()}`,
);
```

You get a regular Angular `ResourceRef`: `value()`, `status()`, `error()`, `isLoading()`, `hasValue()`, `reload()`, `set()` and `destroy()` work as for `httpResource()`. When a newer query starts, the older one's result is dropped.

Call it in an injection context, such as a field initializer or a constructor, or pass `injector` in the options.

## Waiting for a value

Return `undefined` to run nothing. The resource is then `idle`:

```ts
readonly customer = sqlResource<Customer>(({ sql }) => {
  const id = this.selectedId();
  return id === undefined ? undefined : sql`SELECT * FROM customers WHERE id = ${id}`;
});
```

## Optional filters

Build the parts that may be missing as fragments. An empty fragment adds nothing:

```ts
readonly orders = sqlResource<Order>(({ sql }) => {
  const region = this.region();
  return sql`
    SELECT * FROM orders
    WHERE amount >= ${this.minAmount()}
    ${region ? sql`AND region = ${region}` : sql``}`;
});
```

## Keeping the last rows while loading {#keep-previous}

While a new query runs, `value()` goes back to `defaultValue`, so a table flashes empty. With `keepPrevious` it holds the last rows until the new ones arrive:

```ts
readonly orders = sqlResource<Order>(
  ({ sql }) => sql`SELECT * FROM orders WHERE region = ${this.region()}`,
  { defaultValue: [], keepPrevious: true },
);
```

`status()` is still `loading`, so `isLoading()` can dim the table meanwhile.

- The first load has no rows to keep, so it gives `defaultValue`.
- When the query function returns `undefined`, the rows are forgotten.
- After an error `value()` throws, as without the option. The next load shows the last good rows again.
- Rows from `set()` or `update()` count as the last ones.

## Using the result of another resource

`chain()` waits for another resource and gives its value:

```ts
readonly orders = sqlResource<Order>(({ sql, chain }) => {
  const user = chain(this.user);
  return sql`SELECT * FROM orders WHERE region = ${user.region}`;
});
```

## Following a table {#table}

`table()` gives the quoted name of a table, and runs the query again when [`DuckDB.refresh()`](/guide/loading-data#loading-newer-data) has replaced that table:

```ts
readonly orders = sqlResource<Order>(({ sql, table }) => sql`SELECT * FROM ${table('orders')}`);
```

It follows `refresh()` only. After a write of your own, call `reload()`.

## Queries outside a resource

For one-off queries and writes, inject `DuckDB` and import the tag:

```ts
import { DuckDB, sql } from 'ngx-duckkit';

readonly #duckdb = inject(DuckDB);

async remove(id: number) {
  await this.#duckdb.query(sql`DELETE FROM orders WHERE id = ${id}`);
  this.orders.reload();
}
```

## The sql tag {#the-sql-tag}

Values become bound parameters, never part of the SQL text, so user input cannot change the query:

```ts
sql`SELECT * FROM orders WHERE region = ${region}`;
// text: 'SELECT * FROM orders WHERE region = ?', params: [region]

sql`SELECT * FROM orders WHERE id IN ${[1, 2, 3]}`;
// 'SELECT * FROM orders WHERE id IN (?, ?, ?)'
// an empty array gives an empty list: IN matches no row, NOT IN every row

const where = sql`WHERE amount >= ${min}`;
sql`SELECT count(*) AS n FROM orders ${where}`;
// fragments are inlined with their parameters
```

| Value                                | Sent as                                                                             |
| ------------------------------------ | ----------------------------------------------------------------------------------- |
| string, number, boolean, `bigint`    | itself                                                                              |
| `Date`                               | its instant in UTC: see [Dates and time zones](/guide/results#dates-and-time-zones) |
| `null`, `undefined`, `NaN`           | `NULL`                                                                              |
| `Infinity`                           | itself, for `FLOAT` and `DOUBLE`; an error for other types                          |
| an array                             | a list, for `IN`                                                                    |
| a query from `sql` or `toSqlQuery()` | part of the SQL, with its own values                                                |

Table and column names cannot be values. Write them in the template, or quote one known only at run time: ``sql`SELECT * FROM ${sqlIdentifier(table)}` ``.

Backslashes reach DuckDB as written, so `'\d+'` works in a regular expression.

A helper that builds a fragment for several queries takes the tag as a parameter:

```ts
const where = (sql: SqlTag) => sql`WHERE amount >= ${minAmount()}`;
readonly summary = sqlResource(({ sql }) => sql`SELECT region, sum(amount) AS revenue FROM orders ${where(sql)} GROUP BY region`);
```
