# Write, then read again

A write goes through `DuckDB.query()`; then `reload()` reads the table again.

<a href="/ngx-duckkit/demo/#notes" target="_self">Try it live</a>

<<< ../../apps/demo/src/app/examples/notes.ts

## What to notice

- `INSERT` values are bound like any others.
- The database lives in memory, so the notes are gone after a page reload. See `config.path` in [the API](/api#provide-duckdb) to keep them.
- To write several statements in one transaction, use a connection of your own: see [Good to know](/guide/good-to-know).
