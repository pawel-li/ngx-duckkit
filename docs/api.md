---
description: Everything that ngx-duckkit exports.
---

# API

## sqlResource() {#sql-resource}

```ts
sqlResource<Row>(query, options?)
sqlResource(query, schema, options?)
```

A resource with the rows of a query. `Row` is the type of one row, and `value()` is a `Row[]`. See [Writing queries](/guide/queries).

- **`query`** is a function that returns SQL. It runs again when a signal in it changes. It gets `sql`, the [tag](/guide/queries#the-sql-tag), `table()`, which [follows a table](/guide/queries#table), and `chain()`, which [waits for another resource](/guide/queries#using-the-result-of-another-resource). Return `undefined` or `null` to run nothing. SQL that never changes needs no function: ``sqlResource(sql`FROM orders`)``.
- **`schema`** checks the rows and gives them their type. It is a schema from Zod or a similar library, an object with `parse(row)`, or a function. See [Validating rows](/guide/validation).

| Option                  | What it does                                                                                                                                                            |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `defaultValue`          | What `value()` is while the resource is idle or loading. `undefined` if you leave it out                                                                                |
| `keepPrevious`          | `true` keeps the last rows while a new query runs. `false` if you leave it out. See [Keeping the last rows](/guide/queries#keep-previous)                               |
| `equal`                 | Compares two results. When they are equal, nothing on the page changes                                                                                                  |
| `timeout`               | How long DuckDB may take, in milliseconds. Then the resource has an error, though DuckDB goes on. See [A time limit](/guide/queries#timeout)                            |
| `validate`              | Only with a `schema`: `'first'` checks the first row alone, for a large result. `'all'` if you leave it out. See [Checking only the first row](/guide/validation#first) |
| `injector`, `debugName` | The same as for Angular's `resource()`. The [log](/guide/errors#log) has the name too                                                                                   |

A plain string does not compile, because someone may have put values into it. For a text that you trust as a whole, use [`toSqlQuery()`](#sql).

### sqlResource.first() and sqlResource.scalar() {#one-row}

```ts
sqlResource.first<Row>(query, options?)
sqlResource.first(query, schema, options?)
sqlResource.scalar<Value>(query, options?)
```

The same for one row, and for the only column of one row. See [One row, or one value](/guide/queries#one-row).

- **`value()`** is a `Row` or a `Value`, and not a list. A `NULL` stays `null`.
- **`defaultValue`** is one row or value too. You also get it when the query gives no row.
- **`equal`** compares two rows or values.

The other options are those of `sqlResource()`, without `validate`.

## tableResource() {#table-resource}

```ts
tableResource(source, options?)
```

A resource with a table that is dropped when the component is gone. See [From a file that the user picks](/guide/loading-data#picked-files) and [Rows that your app already has](/guide/loading-data#app-rows).

- **`source`** is a function that returns a `File`, SQL for a table of its rows, or an array of objects. It runs again when a signal in it changes, and gets `sql`, `table()` and `chain()`, as the function of `sqlResource()` does. Return `undefined` or `null` for no table.
- **`value()`** is the name of the table, for the `sql` tag. Another resource takes it with `chain()`.
- **`reload()`** makes the table again, for example after an error.

| Option                  | What it does                                                                                                                                                         |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `view`                  | `true` makes a view, for a [large Parquet file](/guide/loading-data#views). It loads nothing, and each query reads what it needs. `false` if you leave it out        |
| `format`                | `'csv'`, `'tsv'`, `'parquet'`, `'json'`, `'jsonl'` or `'ndjson'`, when the name of the file does not end with it                                                     |
| `csv`, `onRejectedRows` | How to read the file when it is CSV, and what gets the rows that `ignore_errors` left out. See [CSV files](/guide/loading-data#csv). A view cannot tell of such rows |
| `types`                 | For an array: the types of some columns, or of all, as `{ day: 'DATE' }`. See [The types of the columns](/guide/loading-data#app-row-types)                          |
| `injector`, `debugName` | The same as for Angular's `resource()`. The [log](/guide/errors#log) has the name too                                                                                |

## provideDuckDB() {#provide-duckdb}

Adds a database to your app, or to one route and its children. It starts with the first query, and stops when the app is destroyed. All options can be left out.

On a route, it also goes on when people leave the route, because Angular keeps the providers of a route. To stop it then, add [`withAutoCleanupInjectors()`](https://angular.dev/api/router/withAutoCleanupInjectors) to your `provideRouter()`.

| Option        | What it does                                                                                                                                                                                                                                                                    |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tables`      | The tables to load, as `{ name: source }`. A source is a URL, `fromHttp()`, or a function that returns `{ data, format }`. See [Loading data](/guide/loading-data). For more, give [an object](#tables)                                                                         |
| `init`        | `({ db, connection }) => …` runs once, after the `tables` and before the first query. See [With your own SQL](/guide/loading-data#with-your-own-sql)                                                                                                                            |
| `storage`     | `opfs('app.db')` keeps the database after a reload. With `{ shared: true }`, all tabs use it together. See [Keeping data](/guide/persistence)                                                                                                                                   |
| `bigint`      | How large integers arrive: `'number'`, or `'bigint'` for exact ones. `'number'` if you leave it out. See [Results](/guide/results)                                                                                                                                              |
| `bundles`     | Where the files of DuckDB are. jsDelivr if you leave it out. See [Serving DuckDB yourself](/guide/self-hosting)                                                                                                                                                                 |
| `extensions`  | The folder with the extensions of DuckDB, such as its Parquet reader. `extensions.duckdb.org` if you leave it out. See [Extensions](/guide/self-hosting#extensions)                                                                                                             |
| `config`      | Goes to `open()` of DuckDB-WASM                                                                                                                                                                                                                                                 |
| `logger`      | A logger of DuckDB-WASM. If you leave it out, nothing is logged                                                                                                                                                                                                                 |
| `log`         | Gets an entry for each query that DuckDB ran. `logQueries` shows them in the console. If you leave it out, nothing is logged. An entry can hold personal data. See [See what DuckDB runs](/guide/errors#log)                                                                    |
| `instantiate` | A function that returns a DuckDB-WASM database, for example one that you already have. It stays yours to stop. It is called again [after DuckDB has failed](/guide/good-to-know#if-the-worker-fails). `bundles`, `extensions`, `config`, `storage` and `logger` then do nothing |

### Options of a table {#tables}

In `tables`, an object in place of a source can have these:

| Option           | What it does                                                                                                                                                     |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `source`         | Where the whole table comes from                                                                                                                                 |
| `maxAge`         | How old the table may be when DuckDB starts, in milliseconds. It needs `storage`. See [Refreshing old tables](/guide/persistence#max-age)                        |
| `incremental`    | `incremental({ changes, key, version, deleted })`: `refresh()` gets only the rows that changed. See [Getting only what changed](/guide/loading-data#incremental) |
| `csv`            | How DuckDB reads the file, when it is CSV: `{ delim: ';', decimal_separator: ',' }`. See [CSV files](/guide/loading-data#csv)                                    |
| `onRejectedRows` | Gets the rows that `csv: { ignore_errors: true }` left out. See [Rows that are wrong](/guide/loading-data#rejected-rows)                                         |

## DuckDB {#duckdb}

Inject it to write, to run a query once, or to use the DuckDB-WASM API. After that, you can call it [anywhere](/guide/queries#outside-a-component).

| Member                        | What it gives                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `query<Row>(sql, options)`    | A promise of the rows. It fails with one of the [errors](/guide/errors). With `{ signal }` you can stop waiting for it, but DuckDB [goes on](/guide/good-to-know#one-connection). With `{ changes: ['orders'] }` (or `[['analytics', 'orders']]` outside `main`) you say which tables it [writes to](/guide/queries#changes). With `{ timeout }` you [limit the time](/guide/queries#timeout). With `{ debugName }` you name it for the [log](/guide/errors#log). |
| `query(sql, schema, options)` | The same, and the [schema](#sql-resource) checks the rows and gives them their type, as in `sqlResource()`. A wrong row fails with a [`SqlRowValidationError`](/guide/errors#sqlrowvalidationerror). With `{ validate: 'first' }` it checks [only the first row](/guide/validation#first)                                                                                                                                                                         |
| `queryArrow(sql, options)`    | A promise of the Apache Arrow table, without an object for each row. It takes the same options as `query()`, and fails in the same way. See [Whole columns, with Arrow](/guide/results#arrow)                                                                                                                                                                                                                                                                     |
| `exec(sql, options)`          | Runs a write or [several statements](/guide/queries#several-statements). Its promise gives no rows. It takes the same options as `query()`, and fails in the same way                                                                                                                                                                                                                                                                                             |
| `transaction(fn, options?)`   | Runs `fn(tx)` inside a transaction on a dedicated connection (`BEGIN`/`COMMIT`/`ROLLBACK`), notifies `changes` only after a successful commit, and always closes the connection. See [Transactions](/guide/queries#transaction)                                                                                                                                                                                                                                   |
| `notifyChanged(tables?)`      | Notifies `sqlResource()` subscribers using `table()`, `databaseSchema()`, and other shared `opfs()` tabs that `tables` (or every tracked table) changed                                                                                                                                                                                                                                                                                                           |
| `toFile(sql, name, options)`  | A promise of the rows as a `File`: CSV, TSV, Parquet, JSON or JSON Lines, by the end of the name. Takes a `signal` and a `timeout` too. See [Export](/guide/results#to-file)                                                                                                                                                                                                                                                                                      |
| `refresh(table, options)`     | Loads one of your `tables` again, and replaces it. See [Loading newer data](/guide/loading-data#loading-newer-data). A table with `incremental()` gets [only what changed](/guide/loading-data#incremental), unless you add `{ full: true }`                                                                                                                                                                                                                      |
| `lastLoadedAt(table)`         | Signal of when `table` was last loaded (Unix ms or `undefined`), case-insensitive and synced across tabs for `maxAge`/`incremental()` tables                                                                                                                                                                                                                                                                                                                      |
| `isRefreshing(table)`         | Signal of whether `table` is currently refreshing (ref-counted across overlapping refreshes)                                                                                                                                                                                                                                                                                                                                                                      |
| `restart()`                   | Ends DuckDB at once, for a query that does not stop. The next query starts it again. You lose what is only in memory. See [End a query that does not stop](/guide/good-to-know#restart)                                                                                                                                                                                                                                                                           |
| `status()`                    | `'idle'`, `'loading'`, `'ready'` or `'error'`                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `error()`                     | Why the status is `'error'`. The next query tries again                                                                                                                                                                                                                                                                                                                                                                                                           |
| `download()`                  | While DuckDB downloads, how far it is: `{ loaded, total }`, in bytes. `total` can be `undefined`. See [Show the download](/guide/good-to-know#download)                                                                                                                                                                                                                                                                                                           |
| `database()`                  | A promise of DuckDB-WASM's `AsyncDuckDB`, to register files or insert Arrow tables                                                                                                                                                                                                                                                                                                                                                                                |
| `connection()`                | A promise of the connection that all queries share. See [Good to know](/guide/good-to-know#connection-is-shared)                                                                                                                                                                                                                                                                                                                                                  |

`database()` also starts DuckDB, so call it early to have it ready for the first query.

## SQL {#sql}

| Export                       | What it does                                                                                                                  |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `` sql`…` ``                 | Makes a query whose values are safe (also exposes `sql.join`). See [Writing queries](/guide/queries#the-sql-tag)              |
| `sqlIdentifier(…name)`       | Puts a table or column name in quotes. See [Names](/guide/queries#names-of-tables-and-columns)                                |
| `sqlJoin(parts, separator?)` | Joins parts of a query, values or rows, with a comma or with a part of your own. See [Joining parts](/guide/queries#sql-join) |
| `sqlLiteral(value)`          | Writes a value into the text, for where [DuckDB takes no value](/guide/queries#no-values)                                     |
| `toSqlQuery(text)`           | Makes a query from text that you trust as a whole, or from `{ text, params }`. `undefined` stays `undefined`                  |
| `isSqlQuery(value)`          | Whether a value is a query from `sql` or `toSqlQuery()`                                                                       |

## Loading and starting

| Export                       | What it does                                                                                                                                             |
| ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `fromHttp(url, options)`     | Loads a table with `HttpClient`, with `onProgress` and `HttpClient` options (`headers`, `params`, `context`, `withCredentials`, `transferCache`).        |
| `readCsv(file, options)`     | `read_csv()` with the options of `csv`, for your own SQL: ``sql`FROM ${readCsv(url, { delim: ';' })}` ``. See [CSV files](/guide/loading-data#csv)       |
| `incremental(options)`       | Has `refresh()` get only the rows of a table that changed. See [Getting only what changed](/guide/loading-data#incremental)                              |
| `opfs(name, options)`        | Keeps the database in the browser, for one tab at a time, or for all with `{ shared: true }`. See [Keeping data](/guide/persistence)                     |
| `selfHostedBundles(folder)`  | Takes the files of DuckDB from your own site, for [one thread](/guide/self-hosting#threads). See [Serving DuckDB yourself](/guide/self-hosting)          |
| `instantiateDuckDB(options)` | Starts DuckDB-WASM without Angular. Takes `bundles`, `extensions`, `config`, `storage` and `logger`                                                      |
| `logQueries`                 | The `log` for `provideDuckDB()` that shows each query in the console, and does nothing in production mode. See [See what DuckDB runs](/guide/errors#log) |

## Rows {#other-exports}

| Export                                      | What it does                                                                                                                                                                                                            |
| ------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `parseRows(rows, schema, query?, options?)` | Checks rows from a connection of your own, as `sqlResource()` and `DuckDB.query()` do. Gives a promise when the schema has async checks. Its error names the `query` if you give one. Takes `{ validate: 'first' }` too |
| `tableToRows(table, bigint?)`               | Makes plain rows from an Arrow table of DuckDB-WASM                                                                                                                                                                     |
| `tableToColumns(table, bigint?)`            | The names and types of its columns. See [Results](/guide/results#columns)                                                                                                                                               |

## Errors

`DuckkitError`, `DuckDBStartError`, `SqlQueryError`, `SqlResultError`, `SqlRowValidationError`, `isDuckkitError()`, `isDuckDBStartError()`, `isSqlQueryError()`, `isSqlResultError()`, `isSqlRowValidationError()` and `DUCKKIT_ERROR_CODE`. See [Errors](/guide/errors).

## Components {#components}

Three optional packages sit on top of `ngx-duckkit`. Each has headless exports at the package root and a styled Tailwind component under `/ui`:

| Package                                              | Headless exports                                                                    | `/ui` exports                                                    |
| ---------------------------------------------------- | ----------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| [`ngx-duckkit-sql-editor`](/components/sql-editor)   | `sqlRunner()`, `DkEditor`, `duckdbDialect`                                          | `SqlEditor`, `provideSqlEditorLabels()`                          |
| [`ngx-duckkit-schema-tree`](/components/schema-tree) | `databaseSchema()`, `DkTree`, `DkTreeItem`, `toSchemaTree()`, `skipSingleParents()` | `SchemaTree`, `DkSchemaTreeActions`, `provideSchemaTreeLabels()` |
| [`ngx-duckkit-upload`](/components/upload)           | `fileImports()`, `DkDropzone`, `FILE_READERS`                                       | `FileUpload`, `provideFileUploadLabels()`                        |

### Labels of the components {#labels}

| Export                            | From                         | What it does                                                                         |
| --------------------------------- | ---------------------------- | ------------------------------------------------------------------------------------ |
| `provideSqlEditorLabels(labels)`  | `ngx-duckkit-sql-editor/ui`  | The words of `dk-sql-editor`. See [its labels](/components/sql-editor#editor-labels) |
| `provideSchemaTreeLabels(labels)` | `ngx-duckkit-schema-tree/ui` | The words of `dk-schema-tree`. See [its labels](/components/schema-tree#tree-labels) |
| `provideFileUploadLabels(labels)` | `ngx-duckkit-upload/ui`      | The words of `dk-file-upload`. See [its labels](/components/upload#upload-labels)    |

They take an object, or a function that can read signals and use `inject()`. See [Labels](/components/#labels).

## Commands {#commands}

These are for the Angular CLI.

| Command                               | What it does                                                                                                                                                 |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `ng add ngx-duckkit`                  | Installs ngx-duckkit and DuckDB, and adds `provideDuckDB()` to your app. With `--self-host`, your app also [serves the files of DuckDB](/guide/self-hosting) |
| `ng generate ngx-duckkit:extensions`  | Puts [extensions](/guide/self-hosting#extensions) of DuckDB into your app                                                                                    |
| `ng generate ngx-duckkit:copy <name>` | Copies the source of a [component](/components/) into your app, so that you can change it                                                                    |

## ngx-duckkit/testing {#testing}

For the tests of your app. See [Testing](/guide/testing).

| Export                           | What it does                                                                                                                                         |
| -------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `provideDuckDBTesting(options?)` | Runs a real DuckDB in Node, with a new database for each test. Accepts `DuckDBOptions` (including `tables`, `init`, `bigint`, `log`, `extensions`)   |
| `provideDuckDBStub()`            | Runs no SQL, and starts no DuckDB. Your test [answers each query](/guide/testing#without-duckdb), with the `DuckDBTestingController` that it injects |
| `textBytes(text)`                | Encodes text into a fresh `Uint8Array` backed by a clean `ArrayBuffer` for `fromHttp()` tests                                                        |
| `jsonBytes(value)`               | Serializes a value as JSON into a fresh `Uint8Array` backed by a clean `ArrayBuffer` for `fromHttp()` tests                                          |

### DuckDBTestingController {#testing-controller}

A query is open until your test has found it. `match` is a part of the SQL, a regular expression, a query from the `sql` tag, or a function that gets the request.

| Member                        | What it does                                                                                                     |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `expectOne(match)`            | Gives the one open query that matches. Throws when there is none, or more than one                               |
| `match(match)`                | Gives all open queries that match, which may be none                                                             |
| `expectNone(match)`           | Throws when an open query matches                                                                                |
| `expectRefresh(table)`        | Gives the open `refresh()` of a table, to answer it with `flush()` or `error(reason)`. Throws when there is none |
| `verify({ ignoreCancelled })` | Throws when a query or a `refresh()` is still open. Call it after each test                                      |
| `changeTables(tables?)`       | Has tables change, as another tab or the SQL editor does. Without `tables`, it may be any                        |
| `setDownload(progress)`       | Sets `DuckDB.download()`, while the status is `'loading'`. The first answer ends it                              |
| `failStart(reason?)`          | DuckDB does not start. All that waits fails with one `DuckDBStartError`                                          |
| `failWorker(reason?)`         | The worker of DuckDB fails. All that waits fails with one `worker-failed` error                                  |

What `expectOne()` and `match()` give has these:

| Member          | What it is                                                                                                                                   |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `query`         | The query, as `{ text, params }`                                                                                                             |
| `file`          | The name of the file, for `toFile()`                                                                                                         |
| `changes`       | The tables that the query says it [writes to](/guide/queries#changes)                                                                        |
| `cancelled`     | Whether nobody waits for it any more, as when a newer query replaced it                                                                      |
| `flush(answer)` | Answers with rows, or with what is in the file for `toFile()`. For `exec()`, leave it out                                                    |
| `error(reason)` | Answers with an error: the message of DuckDB, an object with `kind`, `message` and other fields of a `SqlQueryError`, or an `Error` of yours |

## Types

::: details Every type, for code that needs to name one

| For             | Types                                                                                                                                                                                                                                                                             |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `sqlResource()` | `SqlResource`, `SqlResourceRef`, `SqlResourceQuery`, `SqlResourceContext`, `SqlResourceOptions`, `SqlResourceValueOptions`, `SqlResourceFn`                                                                                                                                       |
| Table resources | `TableResourceSource`, `TableResourceData`, `TableResourceOptions`, `TableResourceRef`                                                                                                                                                                                            |
| SQL             | `SqlTag`, `SqlQuery`, `SqlQueryInit`, `SqlInput`, `SqlParam`, `SqlValue`                                                                                                                                                                                                          |
| Rows            | `SqlRow`, `SqlColumn`, `SqlColumnType`, `BigIntMode`, `ArrowTable`                                                                                                                                                                                                                |
| Schemas         | `SqlRowParser`, `SqlRowParserOptions`, `SqlRowSchema`, `StandardSchemaV1`, `StandardSchemaV1Issue`                                                                                                                                                                                |
| Database        | `DuckDBOptions`, `DuckDBArrowTable`, `DuckDBInitContext`, `DuckDBStatus`, `DuckDBTransaction`, `TransactionOptions`, `TransactionQueryOptions`, `DownloadProgress`, `QueryOptions`, `QueryLogEntry`, `RefreshOptions`, `InstantiateDuckDBOptions`, `DuckDBStorage`, `OpfsOptions` |
| Tables          | `DuckDBTables`, `DuckDBTableOptions`, `DuckDBIncrementalRefresh`, `IncrementalOptions`, `DuckDBTableSource`, `DuckDBTableLoader`, `DuckDBTableContext`, `DuckDBTableFile`, `DuckDBTableFormat`, `FromHttpOptions`, `CsvLoadOptions`, `CsvOptions`, `RejectedRows`, `RejectedRow`  |
| Errors          | `AnyDuckkitError`, `PlainDuckkitErrorCode`, `DuckkitErrorCode`, `DuckDBStartErrorCode`, `SqlResultErrorCode`                                                                                                                                                                      |
| SQL editor      | `SqlRunner`, `SqlRunnerOptions`, `SqlCompletion`, `SqlEditorError`, `SqlRunRequest` from `ngx-duckkit-sql-editor`; `SqlEditorLabels`, `SqlEditorPart` from `ngx-duckkit-sql-editor/ui`                                                                                            |
| Schema tree     | `DatabaseSchema`, `DatabaseSchemaOptions`, `SchemaRunner`, `SchemaNode`, `SchemaNodeKind`, `SchemaRow`, `SchemaCompletion`, `SchemaTreeItem` from `ngx-duckkit-schema-tree`; `SchemaTreeLabels`, `SchemaTreePart` from `ngx-duckkit-schema-tree/ui`                               |
| File upload     | `FileImports`, `FileImportsOptions`, `FileImport`, `FileImportStatus`, `FileReaders`, `RejectedFile`, `RejectionReason` from `ngx-duckkit-upload`; `FileUploadLabels`, `FileUploadPart` from `ngx-duckkit-upload/ui`                                                              |
| Testing         | `DuckDBTestingOptions`, `DuckDBRequestMatch`, `DuckDBTestRequest`, `DuckDBQueryErrorInit`, `DuckDBTestRefresh`                                                                                                                                                                    |

:::
