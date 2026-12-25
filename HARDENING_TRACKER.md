# Hardening tracker

The backlog of the enterprise hardening of `ngx-duckkit`, one row per item. Read this first when you resume.

**How the work runs**

- One agent per item with a real gap, each on a branch of its own (`hardening/NN-…`), one commit per item. No item is batched with another.
- Agents run in small waves on parts of the code that do not overlap. Their branches are reviewed and merged into `feat/hardening` one at a time, in the order of the IDs, each after lint, tests and build are green here.
- Only the integrator edits this file.

**Base:** `main` at `7404746`, which has version 0.4.0 (PR 19), + the restructuring of the core and the editor (`refactor/leaner-core` at `12d1820`), which lands on `main` separately. This branch began at its `9be97f1`, merged the rest after #2, and `main` before #5.

**Names:** the backlog says `provideDuckDb`; the API is `provideDuckDB`, and stays so.

**Status:** `TODO`, `ALREADY_SOLVED` (exists, tested and documented), `DONE`, `SKIPPED` (out of scope, with the reason). An audit verdict in the notes of a `TODO` says what is really missing.

| ID | Item | Status | Commit | Notes |
| --- | --- | --- | --- | --- |
| #1 | DI-scoped DB ownership & `DestroyRef` cleanup | ALREADY_SOLVED | `8fa202a` (tests) | `DuckDB` is provided by `provideDuckDB()` at root or on a route. `DestroyRef` aborts queries and terminates the worker, or only closes the connection for a database from `instantiate`. The only module state is weak maps keyed by a database or connection. Route lifetime and `withAutoCleanupInjectors()` are in `docs/api.md`. Nothing proved that the worker of the library itself ends: `cleanup.spec.ts` now does, also while DuckDB downloads or `init` runs, and for a route beside the app. |
| #2 | SSR safety & zoneless | DONE | `209a165` | SSR was solved and tested (`stays idle on the server…`). DuckDB now starts and runs queries outside the Angular zone; `init`, table loaders, `changes` and the `ErrorHandler` run inside. Measured once with the real Zone.js 0.16: a query with values went from 7 ticks to 2, one of them the caller's own. Tests use a tracking `NgZone`, as Zone.js is not a dependency. Not run: a browser app with Zone.js, a real server render. Left for #8: the queries of the SQL editor still resume in the caller's zone. |
| #3 | Self-hosted WASM/CSP & Vite `ng serve` | DONE | `6b77bf6` | `selfHostedBundles()`, `extensions`, `ng add --self-host` and the CSP table existed. New: a `.wasm` that is missing, of the wrong type, cut off or offline rejects with `start-failed` and says why, after 5 to 30 seconds, or 5 minutes when the server answers nobody; the next query tries again, and with shared tabs the next tab does. A slow download is never given up. A web page in place of a table is refused for `tables` URLs, `fromHttp()` and `refresh()`, but not a CSV that PHP sends as `text/html`. Checked by hand: `ng serve` and a production build with the documented CSP in Chromium, the failures in Firefox and WebKit too. Not run: a real iPhone, a failed host in two real tabs. |
| #4 | DuckDB/Arrow type normalization | DONE | `8ca2258` | Solved before: `bigint: 'number' \| 'bigint'`, dates as UTC milliseconds, errors for values that do not fit. New: tests that put counts, sums, decimals and dates into Angular's four pipes and through `JSON.stringify()`, in both modes and in five time zones; a full table of types in the guide. Fixed: an infinite date in a `UNION` or as a `MAP` key, and `MAP` keys with a `DECIMAL`, `TIME` or `INTERVAL` inside, came out as other values without an error. Cannot be told apart in the result, so documented: `TIMETZ` loses its offset, a `UHUGEINT` from 2^127 on is negative. Time zones ran in Node only, not in browsers. |
| #5 | Testing harness | DONE | `5a48101` | `provideDuckDBTesting()` ran a real DuckDB in Node before. New: `provideDuckDBStub()`, which starts no WebAssembly and no worker. Each query, `toFile()` and `refresh()` waits until the test answers it through `DuckDBTestingController`, modelled on Angular's `HttpTestingController`: match by SQL, pattern, `sql` query or function, check the values, `flush()` or `error()`, `failStart()`, `failWorker()`, `verify()`. A parity spec takes the same steps on the stub and on a real DuckDB, and compares them. Not run: happy-dom and Vitest's browser mode, which are not installed here. |
| #6 | Secondary entry points | ALREADY_SOLVED | base | Stricter than asked: separate npm packages (`ngx-duckkit`, `-sql-editor`, `-schema-tree`, `-upload`), each with a headless entry and `/ui`, plus `ngx-duckkit/testing`. CodeMirror is a peer dependency of `ngx-duckkit-sql-editor` only; lint checks the dependencies. |
| #7 | Imperative query layer | TODO | | `DuckDB.query()` returns a promise, takes a `signal`, and works outside an injection context. **Gap:** no schema in `query()`, no `exec()`, no docs for resolvers, guards, `switchMap`. |
| #8 | Table readiness & invalidation | TODO | | Solved: queries wait for `tables` and `init`; `changes` + `table()` refresh per table, uploads included. **Gap:** writes in the SQL editor tell nobody. |
| #9 | Prepared-statement traps & composition | TODO | | **Gaps, all reproduced:** numbers are bound as `DOUBLE` (wrong results, slow filters); more than 1 MB of values breaks DuckDB until a reload; a large `bigint` in a list finds its neighbour; more than about 100,000 values crash the tag; no `Uint8Array`; no `sql.join`, `sql.literal`. `sqlIdentifier()`, `toSqlQuery()` and empty lists exist. |
| #10 | `ResourceRef` fidelity | TODO | | Solved: a real `ResourceRef`, `undefined` is idle, `keepPrevious` tested across errors and idle. **Gap:** `null` from the query function throws. |
| #11 | Streaming files & OOM cleanup | TODO | | **Gaps:** the upload reads whole files with `arrayBuffer()`; no helper for tables and files that live as long as a component. |
| #12 | Lazy boot & engine status | TODO | | Solved: lazy start, `status()` and `error()` apart from `isLoading()`, `database()` to preload. **Gap:** no download progress. The start that hangs is under #3. |
| #13 | Single-threaded by default | TODO | | Solved: the default bundles have no `coi`. **Gap:** the opt-in to threads and its COOP/COEP needs are not documented, and `selfHostedBundles()` cannot give them. |
| #14 | Superseding, serialization, timeout | TODO | | Solved: latest wins, one queue, cancel in the editor. **Gap:** no `timeout`, and nothing stops or replaces a worker that is stuck. |
| #15 | Authenticated loading through `HttpClient` | TODO | | `fromHttp()` runs through interceptors. **Gap:** no download progress. |
| #16 | Large results & validation cost | TODO | | Rows come from Arrow's buffers, about ten times faster since PR 20. **Gap:** a schema always checks every row; no Arrow result from `DuckDB`. |
| #17 | Dirty CSV & European locales | TODO | | **Gap:** no reader options in `tables`, `fromHttp()` or the upload; `2,50` stays text; one `n/a` fails the import; an empty file replaces a good table. |
| #18 | Theming, accessibility & labels | TODO | | Solved: theme variables, no `::ng-deep`, axe tests, keyboard use. **Gap:** a few English strings are fixed in the templates. |
| #19 | Offline/CSP extensions | ALREADY_SOLVED | base | `extensions` sets `custom_extension_repository` before anything loads; `ng generate ngx-duckkit:extensions` fetches them. `docs/guide/self-hosting.md` lists what triggers each download and the CSP. Autoloading is DuckDB's own setting, for `init` or `config`. |
| #20 | OPFS & several tabs | ALREADY_SOLVED | base | `opfs('app.db')` with Web Locks and the error `storage-in-use`; `{ shared: true }` lets all tabs use one database, and the next tab takes over. Unit tests in `opfs/` and `tabs/`, browser tests in `e2e/opfs.spec.ts` and `e2e/tabs.spec.ts`. |
| #21 | Typed errors & query log | TODO | | Solved: `DuckDBStartError`, `SqlQueryError`, `SqlResultError`, `SqlRowValidationError`, with codes, query and values. **Gap:** no log of queries. |
| #22 | Safari/iOS worker eviction | TODO | | Solved: a worker that reports an error is replaced by the next query; storage errors are typed. **Gaps:** after a WebAssembly trap (out of bounds, out of memory) `status()` stays `ready` and every query fails; a worker that dies silently is not noticed. |
| #23 | Dashboard helpers | TODO | | `toFile()` exports CSV, Parquet and JSON. **Gap:** no `syncTable`, no reactive list of tables in the core (the schema tree has its own, reloaded by hand). |
| #24 | Standard Schema & strict flags | TODO | | Standard Schema is native; `sideEffects: false`. **Gap:** `exactOptionalPropertyTypes` and `noUncheckedIndexedAccess` are off, and the published types are not checked with them. |
| #25 | Scalar & single row | TODO | | **Gap:** no `sqlResource.first()` or `.scalar()`. |
| #26 | Top-level `sql` tag | ALREADY_SOLVED | base | `sql` is a pure export of `ngx-duckkit`, the same function that the callback receives. Fragments nest with their values (`inlines nested fragments with their parameters in order`). |
| #27 | In-flight deduplication | SKIPPED | base | Evaluated. Local queries take milliseconds and share one queue. Sharing a run needs a key over text, values, table versions and parser, and rows are mutable objects that two components would then share. Aborting one reader must not stop the other. For apps that want it, TanStack Query does this, and `docs/guide/tanstack-query.md` shows how. |
| #28 | Forward `equal` | ALREADY_SOLVED | base | `equal` goes to Angular's `resource()`, only ever with two lists of rows. Tests: `does not notify when equal says that the new rows are the same`, `calls equal only with two row arrays, never the undefined default`. |
| #29 | Docs & landing page | TODO | | **Gap:** exact Angular range on README and landing page, `.value()` guards in the first examples, a tip for SQL highlighting. Last, so that it covers the rest. |

## For the changelog

What an app may notice, beyond the commit subjects:

- **#3** `fromHttp()` asks `HttpClient` for the whole response, to see its type. A hand-made fake of `HttpClient.get()` in a test must return an `HttpResponse`. `provideHttpClientTesting()` needs no change. For CSV and TSV in `tables` there is one more request, for the first 1,000 bytes.
- **#4** A `MAP` whose keys have a `DECIMAL`, `TIME` or `INTERVAL` inside, and an infinite date in a `UNION` or as a `MAP` key, now reject with `unsupported-type`. They gave a wrong value before.
