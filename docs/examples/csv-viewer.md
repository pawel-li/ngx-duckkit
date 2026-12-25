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
- `file.text()` reads all of the file into memory first. For a very large one, use `registerFileHandle()`.

You need this only to write the SQL yourself. If not, [`tableResource()`](/guide/loading-data#picked-files) does it in one line, also for Parquet, JSON and large files, and with [another separator](/guide/loading-data#csv). The [file upload](/components/upload) takes dropped files too, and keeps the tables.
