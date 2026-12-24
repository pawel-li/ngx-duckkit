---
description: How DuckDB's types arrive in JavaScript.
---

# Results and types

Each row is a plain object. This is what the values in it are:

<Example name="guide/types" live />

| DuckDB                                                                       | JavaScript                                                                                    |
| ---------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| `TINYINT`, `SMALLINT`, `INTEGER` and their unsigned forms, `FLOAT`, `DOUBLE` | `number`                                                                                      |
| `BIGINT`, `UBIGINT`, `HUGEINT`, `UHUGEINT`                                   | `number`, or `bigint` with the option [`bigint: 'bigint'`](#bigint)                           |
| `DECIMAL`                                                                    | the nearest `number`; without decimals, the same as `BIGINT`                                  |
| `DATE`, `TIMESTAMP`, `TIMESTAMPTZ`                                           | `number`: milliseconds since 1970 in UTC, which Angular's `DatePipe` takes                    |
| `TIME`, `TIMETZ`                                                             | `number`: milliseconds since midnight; a `TIMETZ` [loses its offset](#values-that-do-not-fit) |
| `VARCHAR`, `ENUM`, `UUID`                                                    | `string`                                                                                      |
| `JSON`                                                                       | `string`: the JSON text, for `JSON.parse()`                                                   |
| `BOOLEAN`                                                                    | `boolean`                                                                                     |
| `LIST`, `ARRAY`                                                              | an array                                                                                      |
| `STRUCT`, `MAP`                                                              | an object; the keys of a `MAP` become text                                                    |
| `UNION`                                                                      | the value it holds                                                                            |
| `BLOB`, `GEOMETRY`, `BIT`, `BIGNUM`                                          | `Uint8Array`                                                                                  |
| `NULL`                                                                       | `null`                                                                                        |

Some functions give a larger type than the column has. `count(*)` is a `BIGINT`, and `sum()` of integers is a `HUGEINT`, so both follow the `bigint` option. `avg()` is a `DOUBLE`.

## Values that do not fit {#values-that-do-not-fit}

When JavaScript cannot hold a value, you do not get a wrong one in its place. The query fails with a `SqlResultError` that names the column. Change the column in your SQL:

| The problem                                                          | What to do                                                                       |
| -------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| a number above 2^53 − 1, such as a long id                           | `id::VARCHAR`, or the option `bigint: 'bigint'`                                  |
| an `INTERVAL`                                                        | `epoch(wait)` for seconds, or `wait::VARCHAR`                                    |
| a date such as `'infinity'`                                          | leave it out, or cast it to `VARCHAR`                                            |
| a `MAP` whose keys have a `DECIMAL`, `TIME` or `INTERVAL` inside     | make the key text, or cast the column to `VARCHAR`                               |
| a struct without names, such as `(a, b)`                             | give it names: `{'a': a, 'b': b}`                                                |
| two columns with one name, as in `SELECT *` with a `JOIN`            | rename one with `AS`, join with `USING (id)`, or use `SELECT * EXCLUDE (b.name)` |
| a `UNION` with a `DECIMAL`, `TIME`, `INTERVAL`, list or struct in it | take one member out with `union_extract(…)`, or cast it to `VARCHAR`             |

Some values give no error, so cast them to `VARCHAR` yourself when you need them exactly:

- A `TIMETZ` arrives without its offset: `12:00:00+02` and `12:00:00+00` are both 43200000. The result does not tell it from a `TIME`.
- A `UHUGEINT` of 2^127 or more arrives as a negative number. The result does not tell it from a `HUGEINT`.
- A `DECIMAL` with more than about 15 digits is rounded.
- `BIT`, `BIGNUM` and `GEOMETRY` arrive as bytes: `BIT` and `BIGNUM` in DuckDB's own form, `GEOMETRY` as WKB.

## With `bigint: 'bigint'` {#bigint}

Every `BIGINT`, `UBIGINT`, `HUGEINT`, `UHUGEINT` and `DECIMAL` without decimals is then a `bigint`, however small, also inside a list or struct. That includes `count(*)` and `sum()` of integers. Not everything takes a `bigint`:

- `JSON.stringify()` throws a `TypeError`, so NgRx DevTools, `localStorage` and a plain `HttpClient.post()` cannot take such rows.
- `CurrencyPipe`, `DecimalPipe` and `PercentPipe` throw, as they take only a `number` or text.

For these, cast the column in SQL: `count(*)::INTEGER` gives a number, and `id::VARCHAR` the exact id as text. For JSON alone, a replacer is enough: `JSON.stringify(rows, (_, v) => (typeof v === 'bigint' ? String(v) : v))`.

## Dates and time zones {#dates-and-time-zones}

A `DATE` arrives as midnight in UTC. Format it in UTC too. If you do not, people in America see the day before:

<Example name="guide/dates" />

The same is true for a `TIMESTAMP`. A `TIMESTAMPTZ` is a moment, so leave out `'UTC'` to show it in the user's own time.

`DatePipe` has two limits, though the value in the row is right:

- Some dates before the 1920s show as the day before, as time zones were then a few seconds off a whole minute.
- A `TIMESTAMP` at a time that the user's clocks skip, on the night they go forward, shows an hour later.

Where this matters, format with `Intl.DateTimeFormat` and `timeZone: 'UTC'`, or get text from SQL, with `day::VARCHAR`.

### A date that the user picks

Send it as text, `'2026-03-01'`. An `<input type="date">` already gives you that:

<Example name="guide/picked-date" />

A date picker that gives a `Date` is different. The date starts at midnight where the user is, and east of UTC that is still the day before in UTC. Turn it into text first: `formatDate(picked, 'yyyy-MM-dd', 'en-US')`. For a `TIMESTAMP`, use `'yyyy-MM-dd HH:mm:ss'`.

A `Date` that you made from a value in a row needs none of this. It matches that row, unless the `TIMESTAMP` has microseconds. A `Date` has only milliseconds.

## Names and types of the columns {#columns}

`tableToColumns()` tells you what is in each column, also when there are no rows:

<Example name="guide/columns" />

The type is one of `'number'`, `'bigint'`, `'string'`, `'boolean'`, `'date'`, `'timestamp'`, `'timestamptz'`, `'time'`, `'list'`, `'struct'`, `'map'`, `'blob'` or `'other'`.

It says what you get in JavaScript, not DuckDB's own type. A `UUID` is a `'string'`, for example. For DuckDB's type, run `DESCRIBE orders`.

The [SQL editor](/components/sql-editor#columns) gives you the same list as `runner.columns()`.

## Saving rows as a file {#to-file}

`toFile()` runs a query and gives you its rows as a `File`. The end of the name says what it becomes: `.csv`, `.tsv`, `.parquet`, `.json`, `.jsonl` or `.ndjson`.

<Example name="guide/save-file" />

- To send the file to a server, give it to `HttpClient.post()`.
- DuckDB writes it in the background, so the page does not freeze. The whole file is in memory. Parquet makes the smallest files.
- Types that [do not fit](#values-that-do-not-fit) in a row, such as `INTERVAL`, are fine here.
- Excel reads a CSV file as UTF-8 only with a mark at the start: `new Blob(['\ufeff', file])`.
- Parquet and JSON need [one more download](/guide/self-hosting#extensions) the first time.
