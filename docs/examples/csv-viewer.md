---
description: Read a CSV file that the user picks, without an upload.
---

# Open a CSV file

Pick a CSV file from your computer. DuckDB reads it in the page and finds out what the columns are. The file does not leave your browser.

<Example name="examples/csv-viewer" live />

## How it works

- `database()` gives the DuckDB-WASM API, here to give DuckDB the text of the file.
- The query returns `undefined` until there is a table, so nothing runs before that.
- `changes: ['upload']` runs it again for the next file, although the SQL stays the same. See [Writing](/guide/queries#changes).
- For a very large file, use `registerFileHandle()`. It does not read all of it into memory first.

The [file upload](/components/upload) does this for you. It also takes dropped files, Parquet and JSON.
