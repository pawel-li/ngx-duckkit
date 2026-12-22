---
description: Everything ngx-duckkit exports.
---

# API

## sqlResource() {#sql-resource}

```ts
sqlResource<T>(query, options?)
sqlResource(query, parser, options?)
```

A resource holding the rows of a query, as plain objects.

- `query`: a query from the `sql` tag, for a query that never changes; or a function that builds the query. The function is reactive: the query runs again when a signal it reads changes and the SQL or one of its values is different. When it returns `undefined`, the resource goes `idle` and runs nothing. It receives:
  - `sql`, the [`sql` tag](/guide/queries#the-sql-tag), so the query needs no import of its own: ``({ sql }) => sql`…` ``;
  - `chain(otherResource)`, from Angular's params context, which waits for another resource and uses its value.

  Neither form takes a string: a template literal without the tag would paste values into the SQL text, so TypeScript rejects it. To run SQL text built at run time that you trust as a whole, such as a query typed into an SQL editor, pass it through `toSqlQuery()`: `() => toSqlQuery(editorText())`.

- `parser` (optional): checks or maps each row. It is a [Standard Schema](https://standardschema.dev) such as a Zod, Valibot or ArkType schema, an object with a `parse(row)` method, or a function. The row type is then the schema's output or what the function returns, so the rows are typed without `z.infer` or a type argument. With a parser, the options come third. See [Validating rows](/guide/validation).
- `options.defaultValue`: the value while idle or loading (defaults to `undefined`).
- `options.equal`, `options.injector`: as for Angular's `resource()`.
- `options.debugName`: the name in Angular DevTools. A query that never changes is named after its SQL; name the others yourself.

It must be called in an injection context (a constructor, a field initializer, a SignalStore feature), unless you pass `injector`.

## provideDuckDB() {#provide-duckdb}

Configures the database for the application, or for one route and its children: each `provideDuckDB()` creates its own database, which starts on the first query and shuts down when its injector is destroyed; queries still running then reject with `destroyed`. It is required: injecting `DuckDB`, or creating a `sqlResource()`, where no `provideDuckDB()` is in scope throws, rather than quietly starting a second, empty database.

| Option        | Purpose                                                                                                                                                                                                                                                      |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `init`        | `({ db, connection }) => …`, runs once before the first query: create tables, load files. Runs in an injection context, so it can call `inject()` before its first `await`. Use the `connection` it receives: `DuckDB.query()` would wait for `init` itself. |
| `bundles`     | Where the DuckDB-WASM files come from. Defaults to jsDelivr; see [Serving DuckDB yourself](/guide/self-hosting).                                                                                                                                             |
| `config`      | Passed to DuckDB-WASM's `open()`. Storing the database in OPFS does not work yet: see [Good to know](/guide/good-to-know#in-memory).                                                                                                                         |
| `logger`      | A DuckDB-WASM logger. Defaults to none.                                                                                                                                                                                                                      |
| `bigint`      | `'number'` (default) or `'bigint'`: how 64-bit integers, `count(*)` included, are returned. A number beyond 2^53 is an error: see [Results](/guide/results).                                                                                                 |
| `instantiate` | Replaces how the database is started, for example to reuse an `AsyncDuckDB` you already have. That database stays yours to shut down: only the connection opened on it is closed.                                                                            |

## DuckDB {#duckdb}

The injectable database, for when you need more than a resource:

- `query<T>(query, { signal? })`: runs a query from the `sql` tag or `toSqlQuery()`, not a string, and resolves to its rows. Rejects with the signal's reason if it aborts; otherwise with one of the [errors](/guide/errors): a `SqlQueryError` if DuckDB rejects the query, a `SqlResultError` if its result cannot become rows, a `DuckDBStartError` if DuckDB did not start, or a `DuckkitError` if the worker failed or the injector was destroyed.
- `status()`: `'idle'`, `'loading'`, `'ready'` or `'error'`; and `error()`, while it is `'error'`: a `DuckDBStartError` if starting failed, or a `worker-failed` error (the next query tries again).
- `database()` and `connection()`: the DuckDB-WASM `AsyncDuckDB` and the connection every query runs on, for anything else the DuckDB-WASM API offers (registering files, inserting Arrow tables).

## Other exports

| Export                                                         | Purpose                                                                                                            |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `sql`                                                          | Builds a query with bound values: see [Writing queries](/guide/queries#the-sql-tag)                                |
| `toSqlQuery()`                                                 | Turns SQL text you trust, or a `{ text, params }` object, into a query. `undefined` passes through                 |
| `sqlIdentifier()`                                              | Quotes a table or column name known only at run time: ``sql`SELECT * FROM ${sqlIdentifier(table)}` ``              |
| `isSqlQuery()`                                                 | Whether a value is a query built by `sql` or `toSqlQuery()`                                                        |
| `parseRows()`                                                  | Checks rows from `DuckDB.query()` the way `sqlResource()` does. Returns a promise when the schema has async checks |
| `tableToRows()`                                                | Turns any Arrow table from DuckDB-WASM into plain rows                                                             |
| `selfHostedBundles()`                                          | Points DuckDB at files on your own origin: see [Serving DuckDB yourself](/guide/self-hosting)                      |
| `instantiateDuckDB()`                                          | Starts DuckDB-WASM without the `DuckDB` service                                                                    |
| `isDuckkitError()`, `DUCKKIT_ERROR_CODE` and the error classes | See [Errors](/guide/errors)                                                                                        |
