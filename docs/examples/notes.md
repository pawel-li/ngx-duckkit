---
description: Insert a row, then read the table again.
---

# Write, then read again

Write with `DuckDB.query()`. Then call `reload()` to read the table again.

<Example name="examples/notes" live />

## How it works

- The text of the note goes into the `INSERT` as a value, like in any other query.
- The database is in memory, so the notes are gone after a reload. [Keep the database](/guide/persistence) to keep them.
- To write in several steps that belong together, use [a transaction](/guide/good-to-know#connection-is-shared).
