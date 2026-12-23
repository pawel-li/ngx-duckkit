---
description: How DuckDB types arrive in JavaScript.
---

# Results and types

Rows are plain objects, which JSON can serialise unless they hold a `BLOB`:

| DuckDB type                    | JavaScript value                                                                        |
| ------------------------------ | --------------------------------------------------------------------------------------- |
| `INTEGER`, `DOUBLE`, …         | `number`                                                                                |
| `BIGINT`, `UBIGINT`, `HUGEINT` | `number`, or `bigint` with `bigint: 'bigint'`                                           |
| `DECIMAL`                      | `number` (cast to `VARCHAR` in SQL to keep exact); without decimals, as `BIGINT`        |
| `DATE`, `TIMESTAMP`            | epoch milliseconds, as `DatePipe` accepts                                               |
| `TIME`                         | milliseconds since midnight                                                             |
| `LIST`, `STRUCT`, `MAP`        | arrays and objects, with their values converted                                         |
| `VARCHAR`, `ENUM`, `UUID`      | `string`                                                                                |
| `BOOLEAN`                      | `boolean`                                                                               |
| `BLOB`                         | `Uint8Array`                                                                            |
| `BIT`, `BIGNUM`                | DuckDB's internal bytes: cast to `VARCHAR` in SQL                                       |
| `INTERVAL`                     | an error: use `epoch(duration)` for seconds, or cast to `VARCHAR`                       |
| `UNION`                        | the member's value; an error when a member is a `DECIMAL`, `TIME`, `INTERVAL` or nested |

A value that JavaScript cannot hold is an error, never a wrong value. The query then fails with a `SqlResultError` that names the column:

- **Integers beyond 2^53 − 1**, such as `hash()` values and snowflake ids. Cast them to `VARCHAR` in SQL, or set `bigint: 'bigint'` to get every 64-bit integer, `count(*)` included, as a `bigint`.
- **Dates out of range**, such as `'infinity'`.
- **Structs with unnamed fields**, such as `(a, b)`. Name them: `{'a': a, 'b': b}`.
- **Two columns with the same name**, as `SELECT *` over a join often gives. Rename one with `AS`, join with `USING (id)`, or leave one out with `SELECT * EXCLUDE (b.name)`.

## Columns

`runner.columns()` of the [SQL editor](/components/sql-editor#columns) and `tableToColumns()` say which of these a column holds: `'number'`, `'bigint'`, `'string'`, `'boolean'`, `'date'`, `'timestamp'`, `'timestamptz'`, `'time'`, `'list'`, `'struct'`, `'map'`, `'blob'`, or `'other'` for an `INTERVAL` or a `UNION`. This is not the DuckDB type: a `UUID` is a `'string'`, and a `HUGEINT` a `'number'` or a `'bigint'`. For that one, run `DESCRIBE`.

## Dates and time zones

A `DATE` arrives as midnight UTC, and a `TIMESTAMP` as its wall-clock time in UTC. Format both in UTC, or people west of it see the day before:

```html
{{ order.ordered_on | date: 'mediumDate' : 'UTC' }}
```

A `Date` that you pass as a value is sent as its instant in UTC, so one made from a row matches that row.

A date the user picked is different: it is midnight in their time zone, which east of UTC is still the day before. Pass those as text:

```ts
import { formatDate } from '@angular/common';

sql`SELECT * FROM orders WHERE ordered_on = ${formatDate(picked, 'yyyy-MM-dd', 'en-US')}`;
sql`SELECT * FROM visits WHERE started_at >= ${formatDate(from, 'yyyy-MM-dd HH:mm:ss', 'en-US')}`;
```
