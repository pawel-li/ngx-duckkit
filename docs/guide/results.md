---
description: How DuckDB types arrive in JavaScript.
---

# Results and types

Rows are plain objects, which JSON can serialise unless they hold a `BLOB`:

| DuckDB type                    | JavaScript value                                                                            |
| ------------------------------ | ------------------------------------------------------------------------------------------- |
| `INTEGER`, `DOUBLE`, …         | `number`                                                                                    |
| `BIGINT`, `UBIGINT`, `HUGEINT` | `number`, or `bigint` with `bigint: 'bigint'`                                               |
| `DECIMAL`                      | `number` (cast to `VARCHAR` in SQL to keep exact)                                           |
| `DATE`, `TIMESTAMP`            | epoch milliseconds, as `DatePipe` accepts                                                   |
| `TIME`                         | milliseconds since midnight                                                                 |
| `LIST`, `STRUCT`, `MAP`        | arrays and objects, with their values converted                                             |
| `VARCHAR`, `ENUM`, `UUID`      | `string`                                                                                    |
| `BOOLEAN`                      | `boolean`                                                                                   |
| `BLOB`                         | `Uint8Array`                                                                                |
| `BIT`, `BIGNUM`                | DuckDB's internal bytes: cast to `VARCHAR` in SQL                                           |
| `INTERVAL`                     | not readable: the query fails (see below)                                                   |
| `UNION`                        | the member's value; not readable when a member is a `DECIMAL`, `TIME`, `INTERVAL` or nested |

In the default `'number'` mode, an integer beyond `Number.MAX_SAFE_INTEGER` (2^53 − 1, about 9 × 10^15) cannot be held exactly, so the query fails with a `SqlResultError` (`unsupported-type`) that names the column, rather than return a rounded value: a rounded id would match the neighbouring rows. Counts, sums and most ids stay far below that; `hash()` values, snowflake-style ids and `epoch_ns()` do not. For those, cast the column to text in SQL (`hash(x)::VARCHAR AS h`), which DuckDB casts back wherever a `BIGINT` is needed, or to `DOUBLE` if a rounded value will do; or set `bigint: 'bigint'` to get every 64-bit integer, `count(*)` included, as an exact `bigint`.

Apache Arrow for JavaScript, which DuckDB-WASM returns results in, decodes `INTERVAL` values wrongly, so a query that returns one fails with a `SqlResultError` (`unsupported-type`) rather than give wrong numbers. Convert intervals in SQL: `epoch(duration)` for seconds, or `CAST(duration AS VARCHAR)`. The same goes for a `UNION` with a member that needs converting, as Arrow does not say which member a value is, for a `STRUCT` with unnamed fields, such as `(a, b)`, and for a date or timestamp out of JavaScript's range, such as `'infinity'`.

Every column needs its own name. `SELECT *` over a join often gives two columns of the same name, and a row object can hold only one of them, so such a query fails with a `SqlResultError` (`duplicate-columns`) rather than lose the other, even when it returns no rows. Rename columns with `AS` (`SELECT a.*, b.name AS b_name`), join with `USING (id)` to keep one key column, or leave a column out with `SELECT * EXCLUDE (b.name)`. Names that differ only in case, such as `x` and `X`, are different keys and work.

## Dates and time zones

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
