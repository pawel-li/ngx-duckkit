# Open a CSV file

The user picks a CSV file and DuckDB reads it in the page. Nothing is uploaded. DuckDB works out the columns and their types.

<a href="/ngx-duckkit/demo/#csv-viewer" target="_self">Try it live</a>

<<< ../../apps/demo/src/app/examples/csv-viewer.ts

## What to notice

- `database()` gives the DuckDB-WASM API, here to register a file.
- The resource stays idle until there is a table, because its query function returns `undefined`.
- For a very large file, use `registerFileHandle()`, which does not read it all into memory first.
