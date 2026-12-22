---
description: Every error the library throws, and how to handle it.
---

# Errors

Every error ngx-duckkit throws is a `DuckkitError` with a `code`, and its subclass carries what you need to handle it. Messages are written for people and may change, so check the class or the `code`. The one exception is a query that is superseded or cancelled: it rejects with its signal's `AbortError`, as `fetch()` does.

| Class                   | `code`                                         | When                                                                                                                                                           | Also has                                                           |
| ----------------------- | ---------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| `DuckDBStartError`      | `not-in-browser`, `bad-bundle`, `start-failed` | DuckDB did not start: on the server, a bundle without a worker script, or the worker, the download or `init` failed                                            | `cause`, the original error, whose message it keeps                |
| `SqlQueryError`         | `query-failed`                                 | DuckDB rejected the query                                                                                                                                      | `query`, `kind`, `subtype`, `position`, `identifier`, `candidates` |
| `SqlResultError`        | `duplicate-columns`, `unsupported-type`        | DuckDB ran the query, but its result cannot become rows                                                                                                        | `columns`, `query`                                                 |
| `SqlRowValidationError` | `row-invalid`                                  | A row does not match the schema                                                                                                                                | `issues`, `index`                                                  |
| `DuckkitError`          | `no-provider`, `destroyed`, `worker-failed`    | No `provideDuckDB()` in scope; `DuckDB` used after its injector was destroyed, or destroyed while the query ran; or the worker failed after DuckDB had started |                                                                    |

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
