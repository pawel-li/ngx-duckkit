---
description: Filter, sort and write with SQL that follows your signals.
---

# Writing queries

`sqlResource()` takes a function that returns SQL. When a signal in it changes, the query runs again.

<Example name="guide/by-region" />

You get a `SqlResourceRef` (an Angular `ResourceRef` with an extra `safeValue` signal that returns `defaultValue` instead of throwing after an error), with the members that you know from `httpResource()`: `value()`, `safeValue()`, `status()`, `error()`, `isLoading()`, `hasValue()`, `reload()`, `set()` and `destroy()`.

- The type in `sqlResource<Order>()` is that of one row, and `value()` is a list of them. For a single row or a count, see [One row, or one value](#one-row).
- Call it in a field of your class, in a constructor, or anywhere with an `injector` option.
- It runs only when the SQL or one of its values is different from last time.
- When a newer query starts, the result of the older one is thrown away.

## When a query fails {#has-value}

After an error, `value()` throws, as in every Angular resource. A `defaultValue` does not change that. So ask `hasValue()` first, and show `error()` otherwise (or read `safeValue()`, which yields `defaultValue` / `undefined` instead of throwing):

```html
@if (orders.hasValue()) { @for (order of orders.value(); track order.id) {
<li>{{ order.product }}</li>
} } @else if (orders.error(); as error) {
<p role="alert">{{ error.message }}</p>
}
```

Many examples in this guide leave this out, to stay short. [Errors](/guide/errors) lists what can go wrong.

## Values are safe {#the-sql-tag}

Put a value in with `${…}`. For DuckDB it is always a value and never SQL. So nobody can change your query with what they type:

<Example name="guide/sql-tag" />

| You write                       | DuckDB gets                                                                          |
| ------------------------------- | ------------------------------------------------------------------------------------ |
| a string or boolean             | the same value                                                                       |
| a whole number, or a `bigint`   | an `INTEGER`, or a larger type if it needs one                                       |
| another number, such as `0.5`   | a `DOUBLE`                                                                           |
| `null`, `undefined` or `NaN`    | `NULL`                                                                               |
| a `Date`                        | its moment in UTC: see [Dates and time zones](/guide/results#dates-and-time-zones)   |
| a `Uint8Array`                  | a `BLOB`                                                                             |
| a list, as in `id IN ${[1, 2]}` | its items in brackets. With an empty list, `IN` finds nothing, and `NOT IN` all rows |
| another `` sql`…` ``            | its text and its values, as a part of the query                                      |
| `sqlIdentifier('orders')`       | a name in quotes: see [below](#names-of-tables-and-columns)                          |

- Write no quotes around a value. To search in a text, put the `%` into the value: ``LIKE ${`%${word}%`}``.
- A whole number counts as an `INTEGER`: `${7} // ${2}` is `3`, and a result above 2,147,483,647 is an error. If you need another type, write it after the number: `${count}::DOUBLE`.
- `Infinity` works for `FLOAT` and `DOUBLE` columns only.
- A list can have 100,000 items, and a text can have many MB.
- An object, a signal without its `()` or an invalid `Date` is not a value. You get a `TypeError` that says what to do.

Backslashes stay as you write them, so `'\d+'` works in a regular expression. A value in a comment is left out, so you can comment out a line.

## Optional filters

Use `` sql`…` `` for the part that can be missing, and an empty one when it is:

<Example name="guide/optional-filters" />

## Joining parts {#sql-join}

`sqlJoin()` (also available as `sql.join()`) makes one part of a list of them. It puts a comma between them, or what you give it. Here every word is a filter:

<Example name="guide/search-words" />

- If a part has an `OR` in it, put brackets around it before you join it with `AND`.
- Without any parts it is empty, and DuckDB does not take an empty `WHERE`. Start the list with a filter that is always there, such as `` sql`true` ``.
- To insert many rows, give it a list for each: ``sql`INSERT INTO regions VALUES ${sql.join([[1, 'EMEA'], [2, 'APAC']])}` ``.
- For a list in DuckDB, write the square brackets yourself: `[${sql.join(ids)}]`.

## Names of tables and columns {#names-of-tables-and-columns}

`${…}` is for values. A column or table name is not a value, so put it in with `sqlIdentifier()`. It adds the quotes:

<Example name="guide/sort-by" />

For a table in another schema, give each part: `sqlIdentifier('main', 'orders')`.

## Where DuckDB takes no value {#no-values}

In a few places DuckDB takes only what is in the text of the query:

| For                                             | Write                                                                                                                      |
| ----------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `ORDER BY` and `GROUP BY`                       | [`sqlIdentifier(column)`](#names-of-tables-and-columns), or its number: `ORDER BY ${2}` sorts by the second column you get |
| a word, such as `DESC`                          | ``${newest ? sql`DESC` : sql`ASC`}``                                                                                       |
| `CREATE VIEW`, `CREATE MACRO` and `CREATE TYPE` | `sqlLiteral(value)`                                                                                                        |
| a `DEFAULT`, `COMMENT ON` and `ATTACH`          | `sqlLiteral(value)`                                                                                                        |
| the source of a `PIVOT` without an `IN` list    | `sqlLiteral(value)`                                                                                                        |
| a text with several statements                  | `sqlLiteral(value)`                                                                                                        |

`sqlLiteral()` writes a value into the text, with quotes where it needs them. That is as safe as `${value}`. It takes a list too: `WHERE region IN ${sqlLiteral(regions)}`.

- A number needs no `sqlLiteral()`, so `DEFAULT ${5}` works. Only in a `PIVOT` and with several statements it does.
- The name of a file is a value like any other: `read_parquet(${name})`, or `COPY orders TO ${name}`. Only in a view it needs `sqlLiteral()`.

## Keeping the last rows while loading {#keep-previous}

While a new query runs, `value()` goes back to `defaultValue`, so a list is empty for a moment. With `keepPrevious: true` it keeps the last rows until the new ones arrive. Here both run the same slow query:

<Example name="guide/keep-previous" />

`status()` is still `loading`, so you can make the old rows lighter with `isLoading()`, as above.

::: details When exactly does it keep them?

- The first load has no rows to keep, so it gives `defaultValue`.
- When the function returns `undefined` or `null`, the rows are forgotten.
- After an error, `value()` throws, as without the option. The next load shows the last good rows again.
- Rows that you put in with `set()` or `update()` count too, even before the first query runs.

:::

## Waiting until people stop typing {#debounce}

When people type fast, only the first query and the last one run: those in between are dropped while they [wait for their turn](/guide/good-to-know#one-connection). To wait until they stop typing, put Angular's `debounced()` between the signal and the query:

<Example name="guide/debounce" />

`debounced()` gives a resource, so read its `value()`. Angular still marks it as experimental.

## One row, or one value {#one-row}

`sqlResource.first()` gives you the first row in place of a list. `sqlResource.scalar()` gives you a single value, such as a count:

<Example name="guide/one-row" />

They take the same options as `sqlResource()`, and follow signals and tables in the same way.

- **The type** in `first<Order>()` is that of the row, and in `scalar<number>()` that of the value.
- **When there is no row**, `value()` is `defaultValue`, or `undefined` if you leave it out.
- **A `NULL` stays `null`**, also with a `defaultValue`. `sum()` and `max()` give one when they find no rows. Write `scalar<number | null>()`, or `coalesce(sum(amount), 0)` in the SQL.
- **Write `LIMIT 1`** when the query can give more rows. ngx-duckkit does not change your SQL, so DuckDB still runs all of it and sends every row.
- `first()` also takes a [schema](/guide/validation) as the second argument. It checks only the first row.
- `scalar()` needs a query with one column. A row with more is a [`SqlResultError`](/guide/errors#sqlresulterror).

## Waiting for a value

Return `undefined` or `null`, and nothing runs. The resource is `idle` until there is a query:

<Example name="guide/wait-for-value" />

## Using the result of another resource

`chain()` waits for another resource and gives its value. Here the region comes from a user that Angular loads first:

<Example name="guide/chain" />

When you chain a [`tableResource()`](/guide/loading-data#picked-files), it creates its temporary table again by itself once DuckDB starts again, including after a shared-tab restart.

## Following a table {#table}

`table()` gives the name of a table in quotes. It also runs the query again when that table changes: after [`refresh()`](/guide/loading-data#loading-newer-data), after a [write that names it](#changes), and after anything that people write in the [SQL editor](/components/sql-editor#changes). For a table in another schema, pass each part as in `sqlIdentifier()`: `table('analytics', 'orders')`.

<Example name="guide/newer-data" />

## Writing {#changes}

A resource is for reading. To write, inject `DuckDB`, and say in `changes` which tables you change. Every resource that [follows one of them](#table) then runs again by itself, anywhere in your app:

<Example name="guide/remove" />

- This works for any table, also for one from `init` or from a file that the user picked. For a table outside `main`, pass a tuple such as `changes: [['analytics', 'orders']]`.
- If the write fails, nothing runs again.
- Without `changes`, resources keep their old rows, because DuckDB does not say which tables a query changed. Then call `reload()` on each of them (or call `duckdb.notifyChanged(['orders'])` after writing on a custom connection).
- The [schema tree](/components/schema-tree#databaseschema) follows every write with `changes` too, also one that creates or drops a table.

`exec()` gives a promise, which resolves when DuckDB is done. It fails with one of the [errors](/guide/errors). Here you import `sql` from `ngx-duckkit`.

### Transactions {#transaction}

For atomic multi-statement writes with parameterized `sql` queries, use `duckdb.transaction()`. It opens a dedicated connection, runs `BEGIN TRANSACTION`, commits when your callback resolves, rolls back on error or abort, notifies `changes` only after a successful commit, and always closes the connection:

```ts
await this.duckdb.transaction(
  async (tx) => {
    await tx.exec(sql`UPDATE accounts SET balance = balance - ${amount} WHERE id = ${from}`);
    await tx.exec(sql`UPDATE accounts SET balance = balance + ${amount} WHERE id = ${to}`);
    const [row] = await tx.query<{ total: number }>(sql`SELECT sum(balance)::DOUBLE AS total FROM accounts`);
    return row.total;
  },
  { changes: ['accounts'] },
);
```

- `tx` exposes `query()`, `queryArrow()`, `exec()`, and the underlying `connection`.
- Statements run sequentially on the dedicated connection, and calls made after the transaction ends reject.
- If you run writes directly on a custom connection via `database().connect()`, call `duckdb.notifyChanged(['orders'])` (or `duckdb.notifyChanged()` for all tracked tables) so resources, `databaseSchema()`, and other shared `opfs()` tabs refresh.

### Several statements {#several-statements}

`exec()` also takes a text with several statements, separated by `;`. They run one after the other, but not as one transaction:

- When one fails, DuckDB keeps what those before it did, and does not run those after it. Resources that follow `changes` run again then too.
- With a syntax error anywhere, DuckDB 1 runs none of them. DuckDB 2 runs those before the error.
- They cannot have values: DuckDB takes those for one statement at a time. With a `${…}` in the text, `exec()` fails, and runs nothing.
- For all or nothing, use [`duckdb.transaction()`](#transaction) instead of a `BEGIN` in `exec()`.

## A time limit {#timeout}

With `timeout`, in milliseconds, you do not wait for a slow query for ever. After that time it fails with the code [`query-timeout`](/guide/errors#other-errors):

<Example name="guide/time-limit" />

- `sqlResource()`, `query()`, `queryArrow()`, `exec()` and `toFile()` take it, and so does the [SQL editor](/components/sql-editor#timeout).
- It counts from when DuckDB gets the query. Waiting for the download, or for the queries before it, does not count, as a fast query would then fail because of a slow one. To limit the whole wait, use `signal: AbortSignal.timeout(5000)`.
- **DuckDB does not stop.** It cannot stop a query on the connection that your app shares. So the query goes on to its end, and the queries behind it wait, with a `timeout` or without.
- **A write is still done**, unless it fails or DuckDB ends first. Resources that follow its `changes` run again once it is.

If you cannot wait for the end, call [`DuckDB.restart()`](/guide/good-to-know#restart), as the example does.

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
