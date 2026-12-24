---
description: Insert a row, and have the list read the table again.
---

# Write, then read again

Write with `DuckDB.query()`, and say which table you change. The list then reads it again by itself.

<Example name="examples/notes" live />

## How it works

- The query names the table with `table('notes')`, and the write with `changes: ['notes']`. See [Writing](/guide/queries#changes).
- The text of the note goes into the `INSERT` as a value, like in any other query.
- The database is in memory, so the notes are gone after a reload. [Keep the database](/guide/persistence) to keep them.
- To write in several steps that belong together, use [a transaction](/guide/good-to-know#connection-is-shared).
