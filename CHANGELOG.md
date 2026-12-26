## 0.5.0 (2026-12-26)

### 🚀 Features

- **components:** add sqlRunner toFile/query/keepPrevious, SqlEditor extensions/methods, SchemaTree filter model, and runner schema ([4e3d273](https://github.com/pawel-li/ngx-duckkit/commit/4e3d273))
- **ngx-duckkit:** add transactions, notifyChanged, error guards, table metadata, fromHttp options, and testing helpers ([736baa7](https://github.com/pawel-li/ngx-duckkit/commit/736baa7))

### 🩹 Fixes

- harden refresh, tableResource, row-csv, sql-editor, upload, and testing; expand tests and docs ([0f6f91c](https://github.com/pawel-li/ngx-duckkit/commit/0f6f91c))
- resolve runtime, SQL classification, schema-qualified table, and component bugs ([0e52a45](https://github.com/pawel-li/ngx-duckkit/commit/0e52a45))
- **schematics:** support wasm_mvp extensions, idempotent ng-add, and tailwind-merge in copy ([2c1d049](https://github.com/pawel-li/ngx-duckkit/commit/2c1d049))
- **testing:** align stub query error positions, guard handle reads on terminate, and add edge-case tests ([d7c024b](https://github.com/pawel-li/ngx-duckkit/commit/d7c024b))

### ❤️ Thank You

- pawel-li @pawel-li

## 0.4.0 (2026-12-26)

### 🚀 Features

- keepPrevious holds the last rows of sqlResource() while a new query runs ([8cff14b](https://github.com/pawel-li/ngx-duckkit/commit/8cff14b))
- load tables by name with provideDuckDB({ tables }) and fromHttp() ([0ec400f](https://github.com/pawel-li/ngx-duckkit/commit/0ec400f))
- add ngx-duckkit/testing, to test SQL against a real DuckDB in Vitest ([ca8ff41](https://github.com/pawel-li/ngx-duckkit/commit/ca8ff41))
- opfs() keeps the database in the browser after a reload ([3f03393](https://github.com/pawel-li/ngx-duckkit/commit/3f03393))
- refresh a table with DuckDB.refresh(), and follow it with table() in sqlResource() ([9afe978](https://github.com/pawel-li/ngx-duckkit/commit/9afe978))
- changes in DuckDB.query(), which has the resources follow that show the tables a write changes ([3b7ed29](https://github.com/pawel-li/ngx-duckkit/commit/3b7ed29))
- DuckDB.toFile(), which gives the rows of a query as a CSV, Parquet or JSON file ([6cbc947](https://github.com/pawel-li/ngx-duckkit/commit/6cbc947))
- ng add ngx-duckkit, and extensions, for DuckDB to get its Parquet and JSON readers from your own server ([8f6d972](https://github.com/pawel-li/ngx-duckkit/commit/8f6d972))
- tables that refresh with only what changed, or once they are older than maxAge ([27177f3](https://github.com/pawel-li/ngx-duckkit/commit/27177f3))
- opfs('app.db', { shared: true }), a database that all tabs of the app use at once ([afa267b](https://github.com/pawel-li/ngx-duckkit/commit/afa267b))
- incremental() brings the code that merges changes, so that an app without it does not have it ([9be97f1](https://github.com/pawel-li/ngx-duckkit/commit/9be97f1))
- **sql-editor:** give the columns of a result, and show dates in the workbench ([257a426](https://github.com/pawel-li/ngx-duckkit/commit/257a426))
- **sql-editor:** cancel a query that runs, in the worker too ([b078484](https://github.com/pawel-li/ngx-duckkit/commit/b078484))
- **testing:** load tables in provideDuckDBTesting() ([f676154](https://github.com/pawel-li/ngx-duckkit/commit/f676154))
- **testing:** run on DuckDB 2 too, and test it in CI ([5623585](https://github.com/pawel-li/ngx-duckkit/commit/5623585))
- `sqlResource.first()` and `sqlResource.scalar()`, for one row and one value
- `tableResource()`: a table of a picked file, of a query or of rows that the app has, for as long as a component lives
- `timeout` for queries and resources, and `DuckDB.restart()` for one that does not stop
- typed CSV options, such as `delim`, `decimal_separator` and `encoding`, and `onRejectedRows` for the rows that were wrong
- `DuckDB.exec()`, `queryArrow()`, `sqlJoin()`, `sqlLiteral()`, and `validate: 'first'` for large results
- `provideDuckDBStub()` in `ngx-duckkit/testing`: answer the queries of a component without DuckDB
- `log` and `debugName` show what DuckDB runs, and `download()` how far its file is
- the progress and the errors of `HttpClient` in `fromHttp()`
- DuckDB starts again after its worker failed, and says why a start failed
- each option also takes `undefined`, for apps with `exactOptionalPropertyTypes`
- **sql-editor, schema-tree, upload:** labels in your language, and better use by keyboard and screen reader

### 🩹 Fixes

- refresh a table in its own schema, and never from an empty file ([84909e3](https://github.com/pawel-li/ngx-duckkit/commit/84909e3))
- keep responses, stored tables and destroyed resources as they should be ([6a48c48](https://github.com/pawel-li/ngx-duckkit/commit/6a48c48))
- refresh a table from the server, not from DuckDB's copy or the browser's cache ([5ae8959](https://github.com/pawel-li/ngx-duckkit/commit/5ae8959))
- fail for an empty file, keep the columns of a refreshed table without rows, and say when an extension did not download ([7d15326](https://github.com/pawel-li/ngx-duckkit/commit/7d15326))
- the components need the exact version of the core, as they use what is inside it ([1403505](https://github.com/pawel-li/ngx-duckkit/commit/1403505))
- many comments before a query do not hang the page when the tab that runs DuckDB closes ([12d1820](https://github.com/pawel-li/ngx-duckkit/commit/12d1820))
- **docs:** load the examples in a tab from before a deploy ([893ee51](https://github.com/pawel-li/ngx-duckkit/commit/893ee51))
- **schema-tree:** read the schema again when a query restarts DuckDB at once ([b39c75c](https://github.com/pawel-li/ngx-duckkit/commit/b39c75c))
- **sql-editor:** keep a statement whole after a block comment with a quote in it ([5905794](https://github.com/pawel-li/ngx-duckkit/commit/5905794))
- **sql-editor:** do not quote the added limit in the error for a string that is not closed ([4515a43](https://github.com/pawel-li/ngx-duckkit/commit/4515a43))
- **sql-editor:** a bracket in a string no longer makes the editor blame one that is not in the text ([45877d5](https://github.com/pawel-li/ngx-duckkit/commit/45877d5))
- **upload:** read a CSV title with the delimiter in it as a title, not as a row ([74f7ff3](https://github.com/pawel-li/ngx-duckkit/commit/74f7ff3))
- **upload:** do not rename a table because another database has one with its name ([7a3f853](https://github.com/pawel-li/ngx-duckkit/commit/7a3f853))
- `refresh()` loads its table once when it is the call that starts DuckDB
- a text keeps the byte order mark at its start
- values of many MB no longer break DuckDB
- **sql-editor:** a join with two columns of the same name works without a `limit` too
- the error of a query that starts with an empty line points at the right line ([931bd2f](https://github.com/pawel-li/ngx-duckkit/commit/931bd2f))
- with a shared database, a write after a comment inside a comment does not run twice when the tab that runs DuckDB closes ([931bd2f](https://github.com/pawel-li/ngx-duckkit/commit/931bd2f))
- with a shared database, the other tabs hear that the worker failed, and not that a tab closed ([3119184](https://github.com/pawel-li/ngx-duckkit/commit/3119184))
- a `refresh()` that fails before it replaces the table keeps what `maxAge` and `incremental()` go by ([3119184](https://github.com/pawel-li/ngx-duckkit/commit/3119184))
- `set()` works with `keepPrevious` before the first query runs ([3119184](https://github.com/pawel-li/ngx-duckkit/commit/3119184))
- `tableResource()` makes its table again also when DuckDB restarts at once, or in a hidden tab ([907d9a7](https://github.com/pawel-li/ngx-duckkit/commit/907d9a7))
- `validate: 'first'` sees when a schema changes a date or bytes ([5bfe913](https://github.com/pawel-li/ngx-duckkit/commit/5bfe913))
- `fromHttp()` rejects at once when its load is aborted ([5bfe913](https://github.com/pawel-li/ngx-duckkit/commit/5bfe913))
- DuckDB stops starting when its injector is destroyed meanwhile, and frees the database for other tabs ([5bfe913](https://github.com/pawel-li/ngx-duckkit/commit/5bfe913))
- **schema-tree:** read the schema again after every restart of DuckDB, also in a hidden tab ([6afe704](https://github.com/pawel-li/ngx-duckkit/commit/6afe704))
- **schema-tree:** a filter of only spaces does not say that nothing matches ([6afe704](https://github.com/pawel-li/ngx-duckkit/commit/6afe704))
- **sql-editor:** no error about a lost transaction after one that a `COMMIT` or `ROLLBACK` has ended ([4976856](https://github.com/pawel-li/ngx-duckkit/commit/4976856))
- **upload:** a dropzone that is disabled ignores a file picker that is still open, and does not look dragged over ([caff05e](https://github.com/pawel-li/ngx-duckkit/commit/caff05e))

### 🔥 Performance

- read rows from Arrow's buffers, about ten times as fast ([8f9cb6a](https://github.com/pawel-li/ngx-duckkit/commit/8f9cb6a))

### ⚠️ What may change in your app

- `fromHttp()` asks `HttpClient` for the whole response, to see its type. A hand-made fake of `HttpClient.get()` in a test must return an `HttpResponse`. `provideHttpClientTesting()` needs no change. For CSV and TSV in `tables` there is one more request, for the first 1,000 bytes.
- A `MAP` whose keys have a `DECIMAL`, `TIME` or `INTERVAL` inside, and an infinite date in a `UNION` or as a `MAP` key, now reject with `unsupported-type`. They gave a wrong value before.
- The transaction example of "Good to know" caught an error and said nothing. If you copied it, throw the error again after the `ROLLBACK`.
- `refresh()` of a CSV or JSON table fails when a value does not fit the type of its column. Before, the column became text.
- `${7} // ${2}` is `3`, as both are integers now, and a result above 2,147,483,647 is an error: write `${n}::DOUBLE` or `::BIGINT`. An invalid `Date`, an object or a value in quotes in a query throws. Tests that look at the parameters DuckDB-WASM gets no longer see numbers there.
- The upload refuses an empty file. Before, it made a table with a strange column.
- `fromHttp()` listens to the events of `HttpClient`. An interceptor sees `reportDownloadProgress`, which is `false` without `onProgress`.
- With your own `instantiate`, it is called again after DuckDB broke, so it must not return the same database then.
- The upload takes `.txt` and `.csv.gz` files as CSV by default. For the old list, give your own `readers`.
- With `provideDuckDBStub()`, `databaseSchema()` asks again after each answered write with `changes`, so a test has one more query to answer.
- Numbers in the components follow Angular's `LOCALE_ID`, which is `en-US` by default, and no longer the browser. The Run button has `aria-disabled` in place of `disabled`: rename your own `disabled:` classes for it. `label` of the tree and the editor, and `placeholder` of the editor, can be `undefined` in code that reads them.
- After the worker failed, a query on a connection from `DuckDB.database()` rejects. Before, it never ended.
- `refresh()` as the first call of all loads its table once, past the browser's cache. Before, it loaded it twice. A loader gets `refresh: true` in that start.
- Without a `limit`, the SQL editor also shows a join with two columns of the same name, as `id` and `id_1`. A text that starts with a byte order mark keeps it.
- A `limit` of `-1` in the SQL editor is now a `RangeError`, as other negative limits were. Before, it showed no rows.
- The dropzone rejects a file whose whole name is an extension of `accept`, such as `.csv`.
- A `symbol` in a query throws.

### ❤️ Thank You

- pawel-li @pawel-li

## 0.3.2 (2026-12-23)

### 🩹 Fixes

- **ngx-duckkit:** let the first query start from a computed() ([fbb502a](https://github.com/pawel-li/ngx-duckkit/commit/fbb502a))
- **schema-tree:** count rows as numbers with bigint: 'bigint' ([7cc43e7](https://github.com/pawel-li/ngx-duckkit/commit/7cc43e7))
- **schema-tree:** leave what people opened as it was while a filter keeps it open ([de848b2](https://github.com/pawel-li/ngx-duckkit/commit/de848b2))
- **sql-editor:** run every write, also one replaced before its turn, and do not blame a bracket nobody typed ([5622151](https://github.com/pawel-li/ngx-duckkit/commit/5622151))
- **sql-editor:** keep the app's queries out of a transaction in the editor's text ([ca0d318](https://github.com/pawel-li/ngx-duckkit/commit/ca0d318))
- **sql-editor:** do not undo into text the app put in, and quote reserved names in completion ([f88d233](https://github.com/pawel-li/ngx-duckkit/commit/f88d233))
- **sql-editor:** give the editor a connection of its own, so that USE, SET and long queries leave the app alone ([205d858](https://github.com/pawel-li/ngx-duckkit/commit/205d858))
- **sql-editor:** do not hold up the app for a result with an ENUM ([b2c0694](https://github.com/pawel-li/ngx-duckkit/commit/b2c0694))
- **upload:** keep simultaneous imports apart, and never let a disabled dropzone open a file ([ad1572a](https://github.com/pawel-li/ngx-duckkit/commit/ad1572a))
- **upload:** fail an import when the worker crashes, rather than hang with every one after it ([8f4f503](https://github.com/pawel-li/ngx-duckkit/commit/8f4f503))
- **upload:** take any file for accept="*/*" ([e260125](https://github.com/pawel-li/ngx-duckkit/commit/e260125))
- **upload:** find the table that is there when the schema is written in another case ([0898990](https://github.com/pawel-li/ngx-duckkit/commit/0898990))
- **upload:** keep the rows and columns of CSV files whose rows are not all as long ([a3ca16a](https://github.com/pawel-li/ngx-duckkit/commit/a3ca16a))
- **workbench:** quote table names that are SQL keywords ([342d3b1](https://github.com/pawel-li/ngx-duckkit/commit/342d3b1))

### ❤️ Thank You

- pawel-li @pawel-li

## 0.3.1 (2026-12-22)

### 🩹 Fixes

- **schema-tree:** suggest names that work for attached databases, and reload after a worker restart ([2eece00](https://github.com/pawel-li/ngx-duckkit/commit/2eece00))
- **sql-editor:** roll back open transactions, finish writes, and split escape strings and nested comments ([b5f5317](https://github.com/pawel-li/ngx-duckkit/commit/b5f5317))

### ❤️ Thank You

- pawel-li @pawel-li

## 0.3.0 (2026-12-22)

### 🚀 Features

- sqlIdentifier(), a Tailwind theme and a schematic that copies components ([842e2ba](https://github.com/pawel-li/ngx-duckkit/commit/842e2ba))
- ngx-duckkit-sql-editor, an SQL editor connected to DuckDB ([f8fe28c](https://github.com/pawel-li/ngx-duckkit/commit/f8fe28c))
- ngx-duckkit-schema-tree, a tree of tables and columns ([d9b9e3b](https://github.com/pawel-li/ngx-duckkit/commit/d9b9e3b))
- ngx-duckkit-upload, files into DuckDB tables ([5d8e911](https://github.com/pawel-li/ngx-duckkit/commit/5d8e911))

### 🩹 Fixes

- free crashed workers, and stop losing infinite numbers and unnamed fields ([ed2120e](https://github.com/pawel-li/ngx-duckkit/commit/ed2120e))

### ❤️ Thank You

- pawel-li @pawel-li

## 0.2.0 (2026-12-22)

### 🚀 Features

- query DuckDB-WASM from sqlResource() ([3a1fea6](https://github.com/pawel-li/ngx-duckkit/commit/3a1fea6))
- typed errors with codes ([3eda122](https://github.com/pawel-li/ngx-duckkit/commit/3eda122))
- ⚠️  survive worker failures, and refuse unsafe queries and inexact values ([2fde03d](https://github.com/pawel-li/ngx-duckkit/commit/2fde03d))

### ⚠️  Breaking Changes

- survive worker failures, and refuse unsafe queries and inexact values  ([2fde03d](https://github.com/pawel-li/ngx-duckkit/commit/2fde03d))
  sqlResource() and DuckDB.query() no longer take a plain
  string: use the sql tag, or toSqlQuery() for text you trust. Integers beyond
  2^53 - 1 throw SqlResultError unless bigint is 'bigint'. A database returned
  by the instantiate option is no longer terminated.

### ❤️ Thank You

- pawel-li @pawel-li

## 0.1.0 (2026-12-13)

### 🚀 Features

- log from sqlResource() and add CI/CD workflows ([ef04878](https://github.com/pawel-li/ngx-duckkit/commit/ef04878))

### ❤️ Thank You

- pawel