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

- `query`: a function that returns a query. It runs again when a signal it reads changes, and gets `sql`, the [tag](/guide/queries#the-sql-tag), `table(name)`, which gives a quoted name and [follows the table](/guide/queries#table), and `chain()`, which [waits for another resource](/guide/queries#using-the-result-of-another-resource). Return `undefined` to stay `idle`. A query that never changes can be passed as it is.
- `parser`: a Standard Schema such as Zod's, an object with `parse(row)`, or a function. It gives the rows their type: see [Validating rows](/guide/validation).
- `options.defaultValue`: the value while idle or loading. `undefined` by default.
- `options.keepPrevious`: `true` holds the last rows in `value()` while a new query runs, instead of `defaultValue`. `false` by default. See [Keeping the last rows](/guide/queries#keep-previous).
- `options.equal`, `options.injector`, `options.debugName`: as for Angular's `resource()`.

A plain string does not compile, as values may be pasted into it. For SQL that you trust as a whole, such as text from an SQL editor, use `toSqlQuery(text)`.

## provideDuckDB() {#provide-duckdb}

Creates a database for the application, or for one route and its children. It starts on the first query, and shuts down with its injector. Without it, `DuckDB` and `sqlResource()` throw.

| Option        | Purpose                                                                                                                                                                                                                       |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tables`      | `{ name: source }`: tables to load before the first query. A source is the URL of a file, `fromHttp()`, or a function that returns `{ data, format }`. Or `{ name: { source, maxAge, incremental } }`: see [Tables](#tables). |
| `init`        | `({ db, connection }) => …`: runs once, after `tables` have loaded and before the first query. See [With your own SQL](/guide/loading-data#with-your-own-sql).                                                                |
| `bundles`     | Where DuckDB's files come from. Defaults to jsDelivr: see [Serving DuckDB yourself](/guide/self-hosting).                                                                                                                     |
| `extensions`  | The folder with DuckDB's extensions, such as its readers for Parquet and JSON. Defaults to `extensions.duckdb.org`: see [Extensions](/guide/self-hosting#extensions).                                                         |
| `storage`     | `opfs('app.db')` keeps the database after a reload, and `opfs('app.db', { shared: true })` has all tabs use it at once: see [Keeping data](/guide/persistence).                                                               |
| `config`      | Passed to DuckDB-WASM's `open()`.                                                                                                                                                                                             |
| `logger`      | A DuckDB-WASM logger. Defaults to none.                                                                                                                                                                                       |
| `bigint`      | How 64-bit integers arrive: `'number'` (default) or `'bigint'`. See [Results](/guide/results).                                                                                                                                |
| `instantiate` | Starts the database your way, or gives one you have. It stays yours to shut down.                                                                                                                                             |

### Tables {#tables}

A table in `tables` is a source, or an object with these:

| Option        | Purpose                                                                                                                                                             |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `source`      | Where the whole table comes from: see [Loading data](/guide/loading-data)                                                                                           |
| `maxAge`      | How old a table that `storage` keeps may be when DuckDB starts, in milliseconds. An older one is refreshed: see [Refreshing old tables](/guide/persistence#max-age) |
| `incremental` | `{ changes, key, version, deleted }`: has `refresh()` get only the rows that changed. See [Getting only what changed](/guide/loading-data#incremental)              |

## DuckDB {#duckdb}

Inject it for writes, one-off queries and the DuckDB-WASM API.

| Member                                 | What it gives                                                                                                                                                                                                                                           |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `query<T>(query, { signal, changes })` | A promise of the rows. Rejects with one of the [errors](/guide/errors), or the signal's reason. DuckDB [still ends](/guide/good-to-know#one-connection) a query that it runs. `changes` names the tables that a [write](/guide/queries#changes) changes |
| `toFile(query, name, { signal })`      | A promise of a `File` with the rows, as CSV, Parquet or JSON: see [Saving rows as a file](/guide/results#to-file)                                                                                                                                       |
| `refresh(table, { full })`             | Loads one of the `tables` again and replaces it, or gets only what changed if it is `incremental` and not `full`: see [Loading newer data](/guide/loading-data#loading-newer-data)                                                                      |
| `status()`                             | `'idle'`, `'loading'`, `'ready'` or `'error'`                                                                                                                                                                                                           |
| `error()`                              | Why the status is `'error'`. The next query tries again                                                                                                                                                                                                 |
| `database()`                           | DuckDB-WASM's `AsyncDuckDB`, to register files or insert Arrow tables                                                                                                                                                                                   |
| `connection()`                         | The connection `query()` runs on: see [Good to know](/guide/good-to-know#connection-is-shared)                                                                                                                                                          |

## Other exports

| Export                                                         | Purpose                                                                                                            |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `fromHttp(url, { format })`                                    | Loads a table through `HttpClient`, for [`tables`](/guide/loading-data#from-your-own-api)                          |
| `sql`                                                          | Builds a query with bound values: see [Writing queries](/guide/queries#the-sql-tag)                                |
| `toSqlQuery()`                                                 | Turns SQL text you trust, or a `{ text, params }` object, into a query. `undefined` passes through                 |
| `sqlIdentifier()`                                              | Quotes a table or column name known only at run time: ``sql`SELECT * FROM ${sqlIdentifier(table)}` ``              |
| `isSqlQuery()`                                                 | Whether a value is a query built by `sql` or `toSqlQuery()`                                                        |
| `parseRows()`                                                  | Checks rows from `DuckDB.query()` the way `sqlResource()` does. Returns a promise when the schema has async checks |
| `tableToRows()`                                                | Turns any Arrow table from DuckDB-WASM into plain rows                                                             |
| `tableToColumns()`                                             | The columns of such a table, as `{ name, type }`, also without rows: see [Results](/guide/results#columns)         |
| `opfs(name, { shared })`                                       | Keeps the database in the browser's private storage, for one tab at a time or for [all](/guide/persistence#tabs)   |
| `selfHostedBundles()`                                          | Points DuckDB at files on your own origin: see [Serving DuckDB yourself](/guide/self-hosting)                      |
| `instantiateDuckDB()`                                          | Starts DuckDB-WASM without the `DuckDB` service                                                                    |
| `isDuckkitError()`, `DUCKKIT_ERROR_CODE` and the error classes | See [Errors](/guide/errors)                                                                                        |

## Commands {#commands}

| Command                               | Purpose                                                                                                                           |
| ------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `ng add ngx-duckkit`                  | Adds DuckDB-WASM and `provideDuckDB()` to an app. With `--self-host`, the app [serves DuckDB's files itself](/guide/self-hosting) |
| `ng generate ngx-duckkit:extensions`  | Puts DuckDB's [extensions](/guide/self-hosting#extensions) in the app. Run it again after an upgrade of DuckDB                    |
| `ng generate ngx-duckkit:copy <name>` | Copies a [component's source](/components/) into the app, for you to edit                                                         |

## ngx-duckkit/testing {#testing}

| Export                           | Purpose                                                                                                                                                |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `provideDuckDBTesting(options?)` | Runs a real DuckDB in Node, with a new database for each test. Takes `tables`, `init` and `bigint` of `provideDuckDB()`. See [Testing](/guide/testing) |
