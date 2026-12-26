---
description: Limits to know about before you go to production.
---

# Good to know

## It runs only in the browser

On a server (SSR), `sqlResource()` stays `idle` with its default value, and `DuckDB.query()` fails. The queries run when the app has loaded in the browser. So a route whose resolver or guard needs DuckDB cannot render on the server: give it `RenderMode.Client` in your server routes.

Zone.js is not needed. With it, DuckDB starts and runs queries outside Angular's zone, so the worker's messages do not run change detection. `init`, table loaders and `changes` run inside.

## Show the download {#download}

DuckDB downloads when the first query runs, and not before. On a slow network that can take a minute. `DuckDB.download()` says how far it is:

<Example name="guide/show-download" />

`loaded` counts the bytes after unpacking: up to about 36 MB, although only about 8 MB travel. `total` is there only when the server says that it sends the file as it is. When it compresses the file, as jsDelivr does, show the megabytes. Do not turn that off to get a bar, as the download takes four times as long without it. In an app with a service worker there is no `total` either.

Keep a text for as long as `status()` is `'loading'`, as `download()` is `undefined`:

- after the download, while DuckDB starts, your `tables` load and `init` runs
- when the file comes from the browser's cache too fast to tell
- when [another tab](/guide/persistence#tabs) runs DuckDB for this one
- when your own `instantiate` starts DuckDB

The button calls `DuckDB.database()`, which starts DuckDB without a query. Call it early yourself, such as when a menu opens, and the first query waits less.

## Queries run one at a time {#one-connection}

All queries of your app share one connection. A slow query makes the others wait.

- A query that still waits is dropped when a newer one replaces it.
- A query that already runs goes on to its end, and its result is dropped. An abort `signal` or a [`timeout`](/guide/queries#timeout) does not stop it either.

Only the [SQL editor](/components/sql-editor#its-own-connection) has a connection of its own. There you can also [cancel](/components/sql-editor#cancel) a query.

## End a query that does not stop {#restart}

`DuckDB.restart()` ends DuckDB at once, whatever it does. What runs or waits fails with the code `worker-failed`, and `DuckDB.status()` is `'error'`. The next query starts DuckDB again, loads `tables` and runs `init`.

::: warning You lose what is only in memory
Tables that you made later are gone, and so are changes to your `tables`. That is why ngx-duckkit never does this by itself, also not after a [`timeout`](/guide/queries#timeout). With [`opfs()`](/guide/persistence), what was saved stays.
:::

- Resources that have their rows keep them. Call `reload()` on one that failed.
- When [tabs share the database](/guide/persistence#tabs), it ends for all of them, whichever tab calls it.
- With your own [`instantiate`](/api#provide-duckdb), that function is called again. DuckDB ends if it came from `instantiateDuckDB()`, so return a new one then. Any other database goes on with the query, and only loses the connection: end it yourself.
- It does nothing before the first query, or while DuckDB downloads.

## Use your own connection for a transaction {#connection-is-shared}

`DuckDB.connection()` gives the connection that all queries share, and `exec()` runs on it too. A `SET` or a `USE` on it changes every query in the app. For a transaction, this is what is safe:

| Transaction                             | Safe?                                                                                                                                                                                                                     |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `BEGIN` and `COMMIT` in two calls       | No. Queries of others run in between, and are in your transaction. A `ROLLBACK` undoes their writes too                                                                                                                   |
| All of it in one `exec()`               | Only while nothing fails. No other query runs in between. But when a statement fails, the transaction stays open, and every later query is in it until somebody sends `ROLLBACK`. With DuckDB 2, they all fail until then |
| On a connection of your own, as follows | Yes                                                                                                                                                                                                                       |

So open your own, and close it at the end:

<Example name="guide/transaction" />

When a step fails, `ROLLBACK` undoes those before it, and `move()` throws the error again. Then its caller knows that nothing was saved.

This is DuckDB-WASM's own connection, so it takes plain text. To send a value, use `connection.prepare()`.

When [the worker fails](#if-the-worker-fails), or `restart()` ends it, a query on your own connection fails too, with a plain `Error` that says so. Open a new connection then. If DuckDB comes from your own `instantiate`, and not from `instantiateDuckDB()`, such a query never ends: do not wait for it without a limit of your own.

Put settings for the whole app in `init`.

When you run a query on the shared connection yourself, its errors arrive as JSON. `DuckDB.query()` turns them into a readable [`SqlQueryError`](/guide/errors#sqlqueryerror).

## If the worker fails

DuckDB runs in a Web Worker. That can crash, or DuckDB can break inside it, so that every query fails. Then:

1. The queries that wait fail with the code `worker-failed`, and `DuckDB.status()` is `'error'`.
2. The next query starts a new worker, loads `tables` and runs `init` again.

Tables that you made later are gone, uploaded files too. With [`opfs()`](/guide/persistence) they stay. Those of [`tableResource()`](/guide/loading-data#picked-files) are made again. When [tabs share the database](/guide/persistence#tabs), DuckDB crashes for all of them.

After an error that is not from DuckDB itself, ngx-duckkit asks DuckDB for something simple. DuckDB counts as broken only when that fails too. The query that failed first is then the `cause` of the error.

A phone can also end the worker of a page in the background, without a word. So when people come back to the page, ngx-duckkit asks the worker whether it is there. If it has nothing else to do and does not answer for 30 seconds, it counts as failed. If it ended while a query ran, that cannot be told from a long query, and the query waits. A [`timeout`](/guide/queries#timeout) and [`restart()`](#restart) help there.

If DuckDB comes from your own [`instantiate`](/api#provide-duckdb), that function is called again. Return a new database then, and stop the old worker yourself. A worker of your own that crashes or ends without a word goes unnoticed.

## Do not load too many rows

Each row becomes an object in the page. Hundreds of thousands of them can freeze it. Add things up in SQL, or show pages with a `LIMIT`. See [Large results](/guide/results#large-results) for these and other ways.

## Angular waits for DuckDB

`ApplicationRef.whenStable()` waits for the first query, download included. Angular's service worker waits for the same moment, but 30 seconds at most. If it should not wait, register it with `registrationStrategy: 'registerImmediately'`.

## The data is in memory

The database is made again on every page load, unless you [keep it with `opfs()`](/guide/persistence). Do not put an `opfs://` path in `config` yourself. DuckDB-WASM can lose your data that way.
