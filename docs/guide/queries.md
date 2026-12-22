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

## Using the result of another resource

`chain()` waits for another resource and gives its value:

```ts
readonly orders = sqlResource<Order>(({ sql, chain }) => {
  const user = chain(this.user);
  return sql`SELECT * FROM orders WHERE region = ${user.region}`;
});
```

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

Builds a query whose interpolated values are bound parameters, never part of the SQL text, so user input cannot change the query:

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

Values can be strings, numbers, booleans, `bigint`, `Date` (sent as its instant in UTC: see [Dates and time zones](/guide/results#dates-and-time-zones) before passing a date the user picked), `null` and `undefined` (sent as `NULL`). `NaN`, which an empty number field gives, is also sent as `NULL`; `Infinity` works with `FLOAT` and `DOUBLE` columns, and is an error for other types. Table and column names cannot be parameters. Write them in the template itself, or quote one known only at run time with `sqlIdentifier()`: ``sql`SELECT * FROM ${sqlIdentifier(table)}` ``.

The SQL text is used as written, so a backslash reaches DuckDB as it would from a `.sql` file: ``sql`SELECT * FROM files WHERE regexp_matches(name, '\d+')` `` matches digits, where a plain template literal would have turned `'\d+'` into `'d+'`. A backtick or `${` cannot be written in the text; bind them as values.

Only queries built by the `sql` tag or `toSqlQuery()` are inlined as fragments. Any other object is bound as a value, so text from outside your code can never run as SQL, and TypeScript rejects a `{ text, params }` object written by hand: pass it through `toSqlQuery()` first.

Inside `sqlResource()`, take the tag from the query function's argument. Import it for everything else: `DuckDB.query()`, and fragments built outside a resource. A helper that builds a fragment for several queries can also take the tag as a parameter, typed `SqlTag`:

```ts
const where = (sql: SqlTag) => sql`WHERE amount >= ${minAmount()}`;
readonly summary = sqlResource(({ sql }) => sql`SELECT region, sum(amount) AS revenue FROM orders ${where(sql)} GROUP BY region`);
```
