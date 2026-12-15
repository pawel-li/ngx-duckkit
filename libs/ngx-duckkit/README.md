# ngx-duckkit

Run SQL in the browser from Angular. `ngx-duckkit` puts [DuckDB-WASM](https://duckdb.org/docs/stable/clients/wasm/overview) behind Angular's Resource API: load your data once, then filter, sort and aggregate it in the page, instead of asking the server again for every view.

> **0.x:** the API may still change before 1.0.

**Docs and live demo:** https://pawel-li.github.io/ngx-duckkit/

## Installation

```bash
npm install ngx-duckkit @duckdb/duckdb-wasm
```

Requires Angular 22. `@duckdb/duckdb-wasm` is a peer dependency, imported only when the first query runs, so it adds nothing to your initial bundle. Its WebAssembly file (about 36 MB, 8 MB gzipped) downloads on first use and is cached by the browser after that.

## Quick start

Configure the database, and load the data once:

```ts
// app.config.ts
import { provideDuckDB } from 'ngx-duckkit';

export const appConfig: ApplicationConfig = {
  providers: [
    provideDuckDB({
      // Runs once, before the first query.
      init: ({ connection }) => connection.query(`CREATE TABLE orders AS FROM 'https://example.com/orders.parquet'`),
    }),
  ],
};
```

Then query it from a component, a service or a store:

```ts
import { sqlResource } from 'ngx-duckkit';

@Component({
  template: `
    @if (orders.hasValue()) {
      @for (order of orders.value(); track order.id) {
        <p>{{ order.product }}: {{ order.amount | currency }}</p>
      }
    }
  `,
})
export class Orders {
  readonly minAmount = signal(100);

  // Runs again, in the browser, whenever minAmount changes. The value is a bound parameter.
  readonly orders = sqlResource<Order>(({ sql }) => sql`SELECT * FROM orders WHERE amount >= ${this.minAmount()} ORDER BY amount DESC LIMIT 20`);
}
```

`sqlResource()` returns a regular Angular `ResourceRef`, so `value()`, `status()`, `error()`, `isLoading()`, `hasValue()`, `reload()`, `set()` and `destroy()` work as they do for `resource()` and `httpResource()`. When a newer query starts, the older one's result is dropped.

## When to use it

ngx-duckkit pays off when people look at the same data in many ways: dashboards, explorers, reports with filters. Each change then runs in the page, with no request to a server. In exchange, it has costs that a server query does not:

- **Start-up.** The first query waits for DuckDB: about 8 MB of WebAssembly to download, then DuckDB starting in a Web Worker and `init` loading your data. The browser caches the download; starting and `init` happen again on every page load. The [demo](https://pawel-li.github.io/ngx-duckkit/) shows how long it takes.
- **Size.** Everything you load is downloaded to the browser and held in the tab's memory, which is limited, above all on phones.
- **Everything you load is visible.** Anyone can read every row you load, in DevTools or with a query of their own. Load only data the user may see in full: a `WHERE` clause in the browser is not access control.
- **Freshness.** What `init` loads is a snapshot. To show newer data, load it again and call `reload()` on the resources that read it.

If a page shows a single view of the data, or the data is large, filtered per user for permissions, or changes often, query the server instead.

## API

### `sqlResource<T>(query, options?)` or `sqlResource(query, parser, options?)`

A resource holding the rows of a query, as plain objects.

- `query`: SQL text or a query from the `sql` tag, for a query that never changes; or a function that builds the query. The function is reactive: the query runs again when a signal it reads changes and the SQL or one of its values is different. When it returns `undefined`, the resource goes `idle` and runs nothing. It receives:
  - `sql`, the [`sql` tag](#sql), so the query needs no import of its own: ``({ sql }) => sql`…` ``;
  - `chain(otherResource)`, from Angular's params context, which waits for another resource and uses its value.

  The function must return a query from the `sql` tag, not a string: a template literal without the tag would paste values into the SQL text, so TypeScript rejects it. To run SQL text built at run time that you trust as a whole, such as a query typed into an SQL editor, pass it through `toSqlQuery()`: `() => toSqlQuery(editorText())`.

- `parser` (optional): checks or maps each row. It is a [Standard Schema](https://standardschema.dev) such as a Zod, Valibot or ArkType schema, an object with a `parse(row)` method, or a function. The row type is then the schema's output or what the function returns, so the rows are typed without `z.infer` or a type argument. With a parser, the options come third. See [Validating rows](#validating-rows).
- `options.defaultValue`: the value while idle or loading (defaults to `undefined`).
- `options.equal`, `options.injector`: as for Angular's `resource()`.
- `options.debugName`: the name in Angular DevTools. A query that never changes is named after its SQL; name the others yourself.

It must be called in an injection context (a constructor, a field initializer, a SignalStore feature), unless you pass `injector`.

#### Validating rows

Pass a schema from any library that implements [Standard Schema](https://standardschema.dev) (Zod 3.24 and later, Valibot, ArkType, Effect Schema and others) as the second argument. ngx-duckkit depends on none of them: install the one you use in your app.

```ts
import { z } from 'zod';

const OrderRow = z.object({
  id: z.number(),
  region: z.enum(['EMEA', 'APAC', 'Americas']),
  total_amount: z.number(),
  ordered_on: z.coerce.date(), // DATE columns arrive as epoch milliseconds
});

// Rows are checked by the schema and typed by its output: z.infer<typeof OrderRow>[]
readonly orders = sqlResource(({ sql }) => sql`SELECT * FROM orders WHERE region = ${this.region()}`, OrderRow);

// Options follow the schema
readonly paid = sqlResource(({ sql }) => sql`SELECT * FROM orders WHERE status = ${'paid'}`, OrderRow, { defaultValue: [] });

// A function works too
readonly names = sqlResource('SELECT name FROM customers', (row) => String(row['name']));

// No parser: plain rows, typed SqlRow unless you pass a type argument
readonly logs = sqlResource(({ sql }) => sql`SELECT * FROM audit_logs ORDER BY created_at DESC LIMIT ${this.limit()}`);
```

When a row does not match, the resource goes into the `error` state with a `SqlRowValidationError`. Its `issues` are the schema's, its `index` is the position of the first failing row, and its message names them: `rows[1] does not match the schema: region: Invalid option: expected one of "EMEA"|"APAC"|"Americas"`. Helpers that take a failure result accept it, such as Zod's `z.prettifyError(orders.error())`. Schemas with async checks work too; the rows are ready once every check has finished.

The schema sees each row after the conversions in [Results](#results): a `DATE` is a number of epoch milliseconds, so use `z.coerce.date()` to get a `Date`, and `count(*)` is a number.

A schema without Standard Schema support works when it has a `parse` method that returns the row or throws; it is called as a method, so schemas built from classes keep working, and what it throws becomes `error()`. So does a function.

### `` sql`…` ``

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

Values can be strings, numbers, booleans, `bigint`, `Date` (sent as its instant in UTC: see [Dates and time zones](#dates-and-time-zones) before passing a date the user picked), `null` and `undefined` (sent as `NULL`). Table and column names cannot be parameters; write them in the template itself.

The SQL text is used as written, so a backslash reaches DuckDB as it would from a `.sql` file: ``sql`SELECT * FROM files WHERE regexp_matches(name, '\d+')` `` matches digits, where a plain template literal would have turned `'\d+'` into `'d+'`. A backtick or `${` cannot be written in the text; bind them as values.

Only queries built by the `sql` tag or `toSqlQuery()` are inlined as fragments. Any other object is bound as a value, so text from outside your code can never run as SQL, and TypeScript rejects a `{ text, params }` object written by hand: pass it through `toSqlQuery()` first.

Inside `sqlResource()`, take the tag from the query function's argument. Import it for everything else: `DuckDB.query()`, and fragments built outside a resource. A helper that builds a fragment for several queries can also take the tag as a parameter, typed `SqlTag`:

```ts
const where = (sql: SqlTag) => sql`WHERE amount >= ${minAmount()}`;
readonly summary = sqlResource(({ sql }) => sql`SELECT region, sum(amount) AS revenue FROM orders ${where(sql)} GROUP BY region`);
```

### `provideDuckDB(options?)`

Configures the database for the application, or for one route and its children: each `provideDuckDB()` creates its own database, which starts on the first query and shuts down when its injector is destroyed. It is required: injecting `DuckDB`, or creating a `sqlResource()`, where no `provideDuckDB()` is in scope throws, rather than quietly starting a second, empty database.

| Option        | Purpose                                                                                                                                                                     |
| ------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `init`        | `({ db, connection }) => …`, runs once before the first query: create tables, load files. Runs in an injection context, so it can call `inject()` before its first `await`. |
| `bundles`     | Where the DuckDB-WASM files come from. Defaults to jsDelivr; see [Serving DuckDB yourself](#serving-duckdb-yourself).                                                       |
| `config`      | Passed to DuckDB-WASM's `open()`, for example a `path` to a database file kept in the browser's private storage (OPFS).                                                     |
| `logger`      | A DuckDB-WASM logger. Defaults to none.                                                                                                                                     |
| `bigint`      | `'number'` (default) or `'bigint'`: how 64-bit integers, `count(*)` included, are returned. Numbers are rounded above 2^53: see [Results](#results).                        |
| `instantiate` | Replaces how the database is started, for example to reuse an `AsyncDuckDB` you already have.                                                                               |

### `DuckDB`

The injectable database, for when you need more than a resource:

- `query<T>(query, { signal? })`: runs a query and resolves to its rows. Rejects with the signal's reason if it aborts; otherwise with one of the [errors](#errors): a `SqlQueryError` if DuckDB rejects the query, a `SqlResultError` if its result cannot become rows, or a `DuckDBStartError` if DuckDB did not start.
- `status()`: `'idle'`, `'loading'`, `'ready'` or `'error'`; and `error()`, a `DuckDBStartError`, while starting failed (the next query tries again).
- `database()` and `connection()`: the DuckDB-WASM `AsyncDuckDB` and the connection every query runs on, for anything else the DuckDB-WASM API offers (registering files, inserting Arrow tables).

### Other exports

`selfHostedBundles()`, `instantiateDuckDB()`, `tableToRows()` (turns any Arrow table from DuckDB-WASM into plain rows), `parseRows()` (checks rows from `DuckDB.query()` the way `sqlResource()` does; it returns a promise when the schema has async checks), the [error classes](#errors), `isDuckkitError()` and `DUCKKIT_ERROR_CODE`, `toSqlQuery()` (turns SQL text, or a `{ text, params }` object written by hand, into a query; `undefined` passes through) and `isSqlQuery()`.

## Results

Rows are plain objects, which JSON can serialise unless they hold a `BLOB`:

| DuckDB type                    | JavaScript value                                  |
| ------------------------------ | ------------------------------------------------- |
| `INTEGER`, `DOUBLE`, …         | `number`                                          |
| `BIGINT`, `UBIGINT`, `HUGEINT` | `number`, or `bigint` with `bigint: 'bigint'`     |
| `DECIMAL`                      | `number` (cast to `VARCHAR` in SQL to keep exact) |
| `DATE`, `TIMESTAMP`            | epoch milliseconds, as `DatePipe` accepts         |
| `TIME`                         | milliseconds since midnight                       |
| `LIST`, `STRUCT`, `MAP`        | arrays and objects, with their values converted   |
| `VARCHAR`, `ENUM`, `UUID`      | `string`                                          |
| `BOOLEAN`                      | `boolean`                                         |
| `BLOB`                         | `Uint8Array`                                      |
| `INTERVAL`                     | not readable: the query fails (see below)         |

In the default `'number'` mode, a 64-bit integer above `Number.MAX_SAFE_INTEGER` (2^53 − 1, about 9 × 10^15) is rounded without a word: `9007199254740993` arrives as `9007199254740992`. Sent back as a value, it is compared as a floating-point number, so `WHERE id = ${row.id}` can match the neighbouring ids too. Counts, sums and most ids stay far below that; `hash()` values, snowflake-style ids and `epoch_ns()` do not. For those, cast the column to text in SQL (`hash(x)::VARCHAR AS h`), which DuckDB casts back wherever a `BIGINT` is needed, or set `bigint: 'bigint'` to get every 64-bit integer, `count(*)` included, as an exact `bigint`.

Apache Arrow for JavaScript, which DuckDB-WASM returns results in, decodes `INTERVAL` values wrongly, so a query that returns one fails with a `SqlResultError` (`unsupported-type`) rather than give wrong numbers. Convert intervals in SQL: `epoch(duration)` for seconds, or `CAST(duration AS VARCHAR)`.

Every column needs its own name. `SELECT *` over a join often gives two columns of the same name, and a row object can hold only one of them, so such a query fails with a `SqlResultError` (`duplicate-columns`) rather than lose the other, even when it returns no rows. Rename columns with `AS` (`SELECT a.*, b.name AS b_name`), join with `USING (id)` to keep one key column, or leave a column out with `SELECT * EXCLUDE (b.name)`. Names that differ only in case, such as `x` and `X`, are different keys and work.

### Dates and time zones

A `DATE` arrives as midnight UTC, and a `TIMESTAMP` as its wall-clock time read as UTC; a `TIMESTAMPTZ` is an instant. Format the first two in UTC: otherwise `DatePipe` shifts them into the browser's time zone, and anywhere west of UTC a date shows as the day before.

```html
{{ order.ordered_on | date: 'mediumDate' : 'UTC' }}
```

A `Date` passed as a value is sent the same way, as its instant in UTC (`toISOString()`), so a value read from a row and passed back matches its row, and a `TIMESTAMPTZ` column compares instants as it should.

A `Date` from a date picker, or from `new Date(2024, 0, 15)`, is different: it holds midnight in the browser's time zone. East of UTC, that instant is still the day before in UTC, so `WHERE ordered_on = ${picked}` matches the wrong day; and a local time compared with a `TIMESTAMP` column is off by the browser's UTC offset. For `DATE` and `TIMESTAMP` columns, pass the day or the wall-clock time as text, which DuckDB casts to the column's type:

```ts
import { formatDate } from '@angular/common';

sql`SELECT * FROM orders WHERE ordered_on = ${formatDate(picked, 'yyyy-MM-dd', 'en-US')}`;
sql`SELECT * FROM visits WHERE started_at >= ${formatDate(from, 'yyyy-MM-dd HH:mm:ss', 'en-US')}`;
```

## Errors

Every error ngx-duckkit throws is a `DuckkitError` with a `code`, and its subclass carries what you need to handle it. Messages are written for people and may change, so check the class or the `code`. The one exception is a query that is superseded or cancelled: it rejects with its signal's `AbortError`, as `fetch()` does.

| Class                   | `code`                                         | When                                                                                                                | Also has                                                           |
| ----------------------- | ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| `DuckDBStartError`      | `not-in-browser`, `bad-bundle`, `start-failed` | DuckDB did not start: on the server, a bundle without a worker script, or the worker, the download or `init` failed | `cause`, the original error, whose message it keeps                |
| `SqlQueryError`         | `query-failed`                                 | DuckDB rejected the query                                                                                           | `query`, `kind`, `subtype`, `position`, `identifier`, `candidates` |
| `SqlResultError`        | `duplicate-columns`, `unsupported-type`        | DuckDB ran the query, but its result cannot become rows                                                             | `columns`, `query`                                                 |
| `SqlRowValidationError` | `row-invalid`                                  | A row does not match the schema                                                                                     | `issues`, `index`                                                  |
| `DuckkitError`          | `no-provider`, `destroyed`                     | No `provideDuckDB()` in scope, or `DuckDB` used after its injector was destroyed                                    |                                                                    |

```ts
const error = orders.error();
if (error instanceof SqlQueryError) {
  // Mark the error in an editor, and offer DuckDB's suggestions.
  editor.mark(error.position, error.message, error.candidates);
} else if (error instanceof DuckDBStartError) {
  notice.set('The database could not start in this browser.');
}
```

A `SqlQueryError` holds what DuckDB reports. For `SELECT nam FROM orders`, where `orders` has the columns `name` and `amount`, among others:

- `kind` is DuckDB's kind of error, here `'Binder'` (others are `'Parser'`, `'Catalog'`, `'Conversion'`, `'Constraint'`, `'IO'`), and `subtype` a narrower one where DuckDB gives it, here `'COLUMN_NOT_FOUND'`.
- `position` is where in `query.text` the error is, as a string index: `7`. `identifier` is what DuckDB did not find, `'nam'`, and `candidates` what it suggests instead, `['name', 'amount']`.
- The message is DuckDB's, with the line it points at: `Binder Error: Referenced column "nam" not found in FROM clause!`, its suggestions, then `LINE 1: SELECT nam FROM orders` with a caret under `nam`.

To give these, DuckDB reports errors on the shared connection as JSON (`SET errors_as_json = true`, made after `init`), so anything you run directly on `connection()` gets JSON messages too. `SET errors_as_json = false` brings text back; `SqlQueryError` then has only `kind` and DuckDB's message.

`isDuckkitError(error)` tells an ngx-duckkit error from any other, including one from another copy of the library, which a package of its own may bring and where `instanceof` fails. `DUCKKIT_ERROR_CODE` names every code and says what it means: `error.code === DUCKKIT_ERROR_CODE.START_FAILED` is the same check as `error.code === 'start-failed'`, as the values are plain strings. New codes may come in minor versions, so give a `switch (error.code)` a `default` branch.

## NgRx

`sqlResource()` is a plain Angular resource, so it needs no adapter. In a SignalStore, create it in `withProps()`, which runs in an injection context; it reads store state like any other signal:

```ts
export const OrdersStore = signalStore(
  withState({ region: 'EMEA' }),
  withProps(({ region }) => ({
    orders: sqlResource<Order>(({ sql }) => sql`SELECT * FROM orders WHERE region = ${region()}`),
  })),
  withMethods((store) => ({
    setRegion: (region: string) => patchState(store, { region }),
  })),
);
```

With `@ngrx/store`, feed `store.selectSignal(selector)` into the query, or call `inject(DuckDB).query()` from an effect. Rows can go into store state as they are.

To keep the previous rows on screen while a new query loads, the demo uses a `linkedSignal` in `withLinkedState()`. `extendResource(…, withPreviousValueOnLoading())` from `@ngrx/signals/resource` works too, but read its `value()` directly: in `@ngrx/signals` 22.0.1, a `computed()` over it stops updating once a reload has happened, whichever resource it wraps.

## Caching with TanStack Query

`sqlResource()` has no cache: each one runs its own query, so two components with the same query run it twice, and coming back to a page runs it again. For results cached by key, shared between components and fetched again after a write, use `DuckDB.query()` as the query function of [TanStack Query](https://tanstack.com/query/latest/docs/framework/angular/overview)'s `injectQuery()`:

```ts
readonly #duckdb = inject(DuckDB);
readonly region = signal('EMEA');

readonly orders = injectQuery(() => ({
  queryKey: ['orders', this.region()] as const,
  queryFn: ({ queryKey: [, region], signal }) =>
    this.#duckdb.query<Order>(sql`SELECT * FROM orders WHERE region = ${region}`, { signal }),
  // The table changes only when you change it.
  staleTime: Infinity,
}));

// After a write, run every orders query again:
queryClient.invalidateQueries({ queryKey: ['orders'] });
```

Import `sql` from `ngx-duckkit` for this, and check rows with `parseRows()` if you use a schema. The [demo](https://pawel-li.github.io/ngx-duckkit/) has a live example.

## Serving DuckDB yourself

By default the DuckDB-WASM files come from jsDelivr, the quickest way to start. In production, serve them from your own origin: your users' browsers then send no request to a third party, the files cannot change or go away under you, and a service worker can cache them with the rest of your app for offline use. Copy them into your build with an asset entry in `project.json` (Nx) or `angular.json`, and point `provideDuckDB()` at them:

```json
{
  "glob": "{duckdb-mvp.wasm,duckdb-eh.wasm,duckdb-browser-mvp.worker.js,duckdb-browser-eh.worker.js}",
  "input": "node_modules/@duckdb/duckdb-wasm/dist",
  "output": "duckdb"
}
```

```ts
provideDuckDB({ bundles: selfHostedBundles('duckdb/') });
```

With a Content Security Policy, allow `'wasm-unsafe-eval'` in `script-src`, so that DuckDB can compile. Self-hosted, the worker starts from your own origin, so `'self'` covers the rest. From jsDelivr, the worker starts from a `blob:` URL, as browsers start workers only from the page's origin: also allow `blob:` in `worker-src`, and `https://cdn.jsdelivr.net` in `script-src` and `connect-src`.

## Good to know

- **Browser only.** DuckDB-WASM runs in a Web Worker. On the server (SSR), `sqlResource()` stays `idle` and holds its default value, and `DuckDB.query()` rejects; the browser runs the queries once the app has loaded there.
- **One connection.** All queries share one connection and run one at a time in the worker. A superseded query is abandoned, not cancelled: it finishes in the worker and its result is dropped.
- **`connection()` is that same connection.** What you run on it applies to every query: a `SET`, a `USE`, and above all a transaction, since queries from resources run inside it until you commit. It also reports errors as JSON, which `SqlQueryError` reads (see [Errors](#errors)). Make settings in `init`, and write inside a transaction on a connection of your own: `await (await duckdb.database()).connect()`, closed when you are done.
- **Large results.** Every row of a result becomes an object on the main thread, so a query that returns hundreds of thousands of rows can freeze the page. Aggregate in SQL, and add a `LIMIT` to queries whose size you don't control.
- **The app is not stable until DuckDB has started.** Angular counts a loading resource as pending work, so `ApplicationRef.whenStable()` waits for the first query, DuckDB's download and `init` included, and so does anything that waits for it. The service worker's default registration strategy, `registerWhenStable:30000`, is one: pass `registrationStrategy: 'registerImmediately'` to `provideServiceWorker()` if it should not wait.
- **In memory.** The database is rebuilt on every page load, unless you open a file in the browser's private storage (OPFS) with `config.path`.

## Links

- Docs and demo: https://pawel-li.github.io/ngx-duckkit/
- Source and issues: https://github.com/pawel-li/ngx-duckkit

## License

MIT
