---
description: Run SQL that the user types, and say what is wrong with it.
---

# A small SQL editor

A plain text field that runs what the user types. There is a mistake in the query: press **Run** to see what DuckDB says about it.

<Example name="examples/sql-editor" live />

## How it works

- `toSqlQuery()` says that you trust the whole text. Use it only for SQL that the user wrote, and never to put values into a text.
- `SqlQueryError` gives the names that DuckDB suggests, and the `position` of the mistake.
- `SELECT * FROM orders` without a `LIMIT` gives 100,000 rows here. In an app, set a limit.

For colors, suggestions and marks in the text, use the [SQL editor component](/components/sql-editor).
