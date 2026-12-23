# Write, then read again

A write goes through `DuckDB.query()` and names the table it changes. The list, which names the same table, reads it again by itself.

<LiveExample name="notes" />

## The code

<<< ../../apps/demo/src/app/examples/notes.ts

## What to notice

- `INSERT` values are bound like any others.
- `table('notes')` in the query and `changes: ['notes']` in the write belong together: see [Writing data](/guide/queries#changes).
- The database lives in memory, so the notes are gone after a page reload.
- To write several statements in one transaction, use a connection of your own: see [Good to know](/guide/good-to-know).
