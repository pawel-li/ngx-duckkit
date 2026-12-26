---
description: Every error the library throws, and what to do about it.
---

# Errors

Every error has a `code` and a class. Check one of these, not the message, as messages can change. Press **Live** and choose some wrong SQL, to see what you get:

<Example name="guide/errors" />

## SqlQueryError

DuckDB did not take the query: `query-failed`. It tells you a lot, for example to mark the place in an editor:

| Field        | For `SELECT produc FROM orders`                                          |
| ------------ | ------------------------------------------------------------------------ |
| `kind`       | `'Binder'`                                                               |
| `subtype`    | `'COLUMN_NOT_FOUND'`                                                     |
| `position`   | `7`: where it is in `query.text`                                         |
| `identifier` | `'produc'`: the name it did not find                                     |
| `candidates` | `['product', 'amount', …]`: names to use in its place, the closest first |
| `query`      | the query that failed, as `{ text, params }`                             |
| `message`    | DuckDB's own message, with the line it is about                          |

A field is `undefined` when DuckDB does not say, and `candidates` is then an empty list.

A query that cannot be sent as it is, such as one with a [value in quotes](/guide/queries#the-sql-tag), is a `SqlQueryError` too. Its message says what to change. But what [cannot be a value](/guide/queries#the-sql-tag) at all, such as an object, is a `TypeError` from the `sql` tag.

## DuckDBStartError

DuckDB did not start. The next query tries again.

| `code`                | Why                                                                                                                              |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `start-failed`        | A [download](#start-failed), the worker, one of your `tables` or `init` failed. The original error is in `cause`                 |
| `storage-in-use`      | The file of [`opfs()`](/guide/persistence#one-tab-at-a-time) is open in another tab. It can be [shared](/guide/persistence#tabs) |
| `storage-unsupported` | [`opfs()`](/guide/persistence#where-it-does-not-work) cannot keep data here                                                      |
| `not-in-browser`      | There is no browser, as on a server                                                                                              |
| `bad-bundle`          | Your `bundles` have no worker script                                                                                             |

### When a file does not arrive {#start-failed}

The message of `start-failed` then has the URL of the file, and says what is wrong. DuckDB itself says nothing when its own `.wasm` file does not come, so ngx-duckkit waits a little and then asks the server:

| What happened to the `.wasm` file                                              | You know after  |
| ------------------------------------------------------------------------------ | --------------- |
| It is missing, it is not sent as `application/wasm`, or the browser is offline | 5 seconds       |
| The connection fails, or breaks off on the way                                 | 30 seconds      |
| The server does not answer, or sends no more                                   | up to 5 minutes |

A slow download, and a slow device, get the time that they need.

If the message speaks of a **web page**, the URL is often wrong. Many servers send the page of the app for a URL that they do not know, or a page to sign in. `Unexpected token '<'` means the same for DuckDB's worker script.

## SqlResultError

DuckDB ran the query, but its result cannot be used. `columns` names the columns. For `unsupported-type`, [what to do](/guide/results#values-that-do-not-fit) depends on the type.

| `code`              | Why                                                                                  |
| ------------------- | ------------------------------------------------------------------------------------ |
| `duplicate-columns` | Two columns have the same name                                                       |
| `unsupported-type`  | A value that JavaScript cannot hold or read                                          |
| `too-many-columns`  | [`sqlResource.scalar()`](/guide/queries#one-row) got a row with more than one column |

## SqlRowValidationError

A row does not match your schema: `row-invalid`. It has `issues`, `index` and `query`. See [Validating rows](/guide/validation#when-a-row-is-wrong).

## Other errors

These are plain `DuckkitError`s:

| `code`           | Why                                                                                                                                                          |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `no-provider`    | There is no `provideDuckDB()` in your app                                                                                                                    |
| `destroyed`      | `DuckDB` was used after its app was destroyed, or the injector of its route                                                                                  |
| `worker-failed`  | DuckDB crashed, broke or is gone: see [If the worker fails](/guide/good-to-know#if-the-worker-fails). Or [`restart()`](/guide/good-to-know#restart) ended it |
| `query-timeout`  | DuckDB took longer than the [`timeout`](/guide/queries#timeout) of the query. It may still work on it, and do a write                                        |
| `tab-closed`     | The tab that ran a [shared database](/guide/persistence#tab-closed) closed during a write, which may be done or not                                          |
| `refresh-failed` | `refresh()` could not [load the table again](/guide/loading-data#loading-newer-data). The original error is in `cause`                                       |
| `unknown-table`  | `refresh()` got a name that is not in your `tables`                                                                                                          |
| `row-changed`    | With [`validate: 'first'`](/guide/validation#first), the schema changed the first row                                                                        |

A query that you cancel, or that a newer one replaces, fails with an `AbortError`, as in `fetch()`.

## See what DuckDB runs {#log}

Nothing is logged unless you ask for it. During development, `logQueries` shows each query in the console, with its rows, its times and its values:

```ts
import { logQueries, provideDuckDB } from 'ngx-duckkit';

provideDuckDB({ log: logQueries });
```

Name your queries to find them, with the `debugName` of `sqlResource()`, `tableResource()`, `query()`, `queryArrow()` and `exec()`. A line then looks like this:

```
[ngx-duckkit] orders: 12 rows, 3.4 ms (waited 120.0 ms) SELECT * FROM orders WHERE region = ? ['EMEA']
```

`logQueries` does nothing in production mode. For anything else, give `log` a function of your own. It gets an entry for each query, once DuckDB is done with it:

| Field       | What it is                                                                                                            |
| ----------- | --------------------------------------------------------------------------------------------------------------------- |
| `query`     | The query, as `{ text, params }`                                                                                      |
| `debugName` | Its name, if you gave one                                                                                             |
| `rows`      | How many rows it gave. `undefined` after an error, and for `exec()`, `toFile()` and `tableResource()`                 |
| `waited`    | How long it waited for its turn, in milliseconds. For the first query, that includes the download and start of DuckDB |
| `took`      | How long DuckDB took, in milliseconds                                                                                 |
| `error`     | Why it failed                                                                                                         |

::: warning Entries can hold personal data
The values are in `query.params`. But `query.text` can hold some too, such as what `sqlLiteral()` or `toSqlQuery()` put there, and DuckDB repeats a part of the SQL, numbers included, in the message of an `error`. `log` also runs in production, so think of this before you send entries to a server.
:::

- The log says what DuckDB did. So it has a query that was cancelled while it ran, but not one that was cancelled before its turn, or that could not be sent. A row that does not match your schema is no error here, because DuckDB ran the query.
- A query that ran into its [`timeout`](/guide/queries#timeout) comes when DuckDB is done with it, with the time that it took in the end, and without an `error` if it worked. When `restart()` ended it, that is the `error`. It is a `query-timeout` only when the time was over before DuckDB began to run the query.
- A query that runs again, because the tab that ran a [shared database](/guide/persistence#tabs) closed, has an entry for each time.
- Not logged are the queries of the [SQL editor](/components/sql-editor), of `tables`, `refresh()` and `init`, those on a connection that you use yourself, and the small ones of ngx-duckkit itself. The one of `databaseSchema()` is logged, under that name.
- `log` runs outside Angular's zone. What it throws goes to Angular's `ErrorHandler`, and the query goes on.
- Do not run a query with `DuckDB` in `log`. That one is logged too, and so on without end.

## Good to know

- When DuckDB [refreshes an old table](/guide/persistence#max-age) at the start, nobody waits for it. If it fails, the error goes to Angular's `ErrorHandler`.
- `isDuckkitError(error)`, `isDuckDBStartError(error)`, `isSqlQueryError(error)`, `isSqlResultError(error)` and `isSqlRowValidationError(error)` also work when your app has two copies of the library. `instanceof` does not.
- `isDuckkitError(error)` narrows to the `AnyDuckkitError` discriminated union, so checking `error.code` unlocks subclass properties directly:

```ts
if (isDuckkitError(error)) {
  switch (error.code) {
    case 'query-failed':
      highlight(error.position, error.candidates);
      break;
    case 'duplicate-columns':
    case 'unsupported-type':
    case 'too-many-columns':
      reportColumns(error.columns);
      break;
    case 'row-invalid':
      showIssues(error.issues, error.index);
      break;
    default:
      showMessage(error.message);
  }
}
```

- `DUCKKIT_ERROR_CODE` has every code. New ones can come in minor versions, so give your `switch` a `default`.
