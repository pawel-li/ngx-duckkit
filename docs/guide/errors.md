---
description: Every error the library throws, and how to handle it.
---

# Errors

Every error is a `DuckkitError` with a `code`. Check the class or the `code`, as messages may change. Only a query that is cancelled, or replaced by a newer one, rejects with something else: its signal's `AbortError`, as in `fetch()`.

| Class                   | `code`                                                                                       | When                                                                                                                                                                                                                                                                                                                                                                       | Also has                                                                                  |
| ----------------------- | -------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| `DuckDBStartError`      | `not-in-browser`, `bad-bundle`, `storage-unsupported`, `storage-in-use`, `start-failed`      | DuckDB did not start: on the server, a bundle without a worker script, a file in [`opfs()`](/guide/persistence) that cannot be kept or is open in another tab, or the worker, the download, one of `tables` or `init` failed                                                                                                                                               | `cause`, the original error, whose message it keeps, after the table's name if one failed |
| `SqlQueryError`         | `query-failed`                                                                               | DuckDB rejected the query                                                                                                                                                                                                                                                                                                                                                  | `query`, `kind`, `subtype`, `position`, `identifier`, `candidates`                        |
| `SqlResultError`        | `duplicate-columns`, `unsupported-type`                                                      | DuckDB ran the query, but its result cannot become rows                                                                                                                                                                                                                                                                                                                    | `columns`, `query`                                                                        |
| `SqlRowValidationError` | `row-invalid`                                                                                | A row does not match the schema                                                                                                                                                                                                                                                                                                                                            | `issues`, `index`                                                                         |
| `DuckkitError`          | `no-provider`, `destroyed`, `worker-failed`, `tab-closed`, `unknown-table`, `refresh-failed` | No `provideDuckDB()` in scope; `DuckDB` used after its injector was destroyed, or destroyed while the query ran; the worker failed after DuckDB had started; the tab that ran a [shared database](/guide/persistence#tab-closed) closed during a write, which may be done or not; `DuckDB.refresh()` got a name that is not in `tables`, or could not load the table again | `cause`, the original error, for `refresh-failed`                                         |

```ts
const error = orders.error();
if (error instanceof SqlQueryError) {
  // Mark the error in an editor, and offer DuckDB's suggestions.
  editor.mark(error.position, error.message, error.candidates);
} else if (error instanceof DuckDBStartError) {
  notice.set('The database could not start in this browser.');
}
```

For `SELECT nam FROM orders`, a `SqlQueryError` has:

| Field        | Value                                        |
| ------------ | -------------------------------------------- |
| `kind`       | `'Binder'`                                   |
| `subtype`    | `'COLUMN_NOT_FOUND'`                         |
| `position`   | `7`, an index in `query.text`                |
| `identifier` | `'nam'`                                      |
| `candidates` | `['name', 'amount']`, what DuckDB suggests   |
| `message`    | DuckDB's message, with the line it points at |

Fields that DuckDB does not report are `undefined`, and `candidates` is then empty.

`isDuckkitError(error)` also recognises errors from another copy of the library, where `instanceof` fails. `DUCKKIT_ERROR_CODE` lists every code. New ones may come in minor versions, so give a `switch` over them a `default`.
