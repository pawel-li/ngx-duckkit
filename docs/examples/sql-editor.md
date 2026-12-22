# SQL editor with error hints

Runs SQL that the user typed, and shows where it went wrong. The query below has a typo, so press _Run_ in the demo to see the hint.

<a href="/ngx-duckkit/demo/#sql-editor" target="_self">Try it live</a>

<<< ../../apps/demo/src/app/examples/sql-editor.ts

## What to notice

- `toSqlQuery()` marks the text as trusted. Use it only when the whole text is the user's own query, never to add values.
- `SqlQueryError` also has `position`, to mark the place in an editor.
- Add a `LIMIT` around queries whose size you do not control.
