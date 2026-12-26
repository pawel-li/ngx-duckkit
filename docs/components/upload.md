---
description: Turn CSV, Parquet and JSON files into DuckDB tables, from Angular.
---

# File upload

People drop files, or choose them, and each one becomes a table. Nothing goes to a server.

<Example name="components/file-upload" live />

A file `Q1 Sales.csv` becomes the table `q1_sales`. When a file does not work, the list says why.

## Install

```bash
npm install ngx-duckkit-upload ngx-duckkit @duckdb/duckdb-wasm
```

Then [set up the styles](/components/#styles).

## dk-file-upload {#dk-file-upload}

| Input or output      | What it is for                                                                                          |
| -------------------- | ------------------------------------------------------------------------------------------------------- |
| `(imported)`         | The files that are tables now (`readonly FileImport[]`), each with its `table` and `rowCount`           |
| `[importer]`         | Your own [`fileImports()`](#fileimports), to change its options                                         |
| `[maxSize]`          | The largest file to take, in bytes                                                                      |
| `disabled`           | Takes no files                                                                                          |
| `class`, `[classes]` | Classes for the upload, and for its parts: `dropzone`, `button`, `hint`, `item`, `rejected` and `error` |

What you put between the tags replaces the text under the button.

### Labels {#upload-labels}

`provideFileUploadLabels()` puts the words of the upload in another language. Here, `Intl.PluralRules` of the browser chooses the plural:

<Example name="components/upload-labels" live />

Why a file or a row could not be read comes from DuckDB, and [stays English](/components/#labels).

## fileImports() {#fileimports}

This is the part that makes the tables. Give it options here:

<Example name="components/upload-options" region="importer" live />

| Option       | What it does                                                                                                                                                                                        |
| ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `onConflict` | When there is a table with that name: `'rename'` makes `sales_2`, `'replace'` replaces it. `'rename'` if you leave it out                                                                           |
| `schema`     | The schema for the tables. `main` if you leave it out                                                                                                                                               |
| `csv`        | How to read the files that are CSV. See [CSV files](#csv)                                                                                                                                           |
| `readers`    | Which files to read, and the DuckDB function for each. CSV (also `.txt` and `.csv.gz`), TSV, Parquet, JSON and JSON Lines if you leave it out. To add to these, start with `FILE_READERS`, as above |
| `injector`   | Only when you call it outside a class field or a constructor                                                                                                                                        |

It gives you:

| Member        | What it does                                                                                         |
| ------------- | ---------------------------------------------------------------------------------------------------- |
| `add(files)`  | Makes the tables, one after the other. The promise gives the files when all are done. It never fails |
| `imports()`   | Every file and its `status`: `'waiting'`, `'loading'`, `'done'` or `'error'`                         |
| `dismiss(id)` | Takes a file off the list. Its table stays                                                           |
| `accept`      | The file types, for a dropzone                                                                       |

## CSV files {#csv}

For files with semicolons or commas in their numbers, give `csv`. The options are those of [`tables`](/guide/loading-data#csv):

```ts
readonly importer = fileImports({
  csv: { delim: ';', decimal_separator: ',', dateformat: '%d.%m.%Y', ignore_errors: true },
});
```

- Parquet and JSON files are read without them.
- With `ignore_errors: true`, rows that DuckDB cannot read are left out. The list says how many, and why for the first three. In your code, `rejectedRows` of the file has the `count` and the `first` ten.
- Without it, a wrong row makes the file fail, or its column becomes text.
- `encoding` can be `'utf-8'`, `'utf-16'` or `'latin-1'`. Turn a file in [another encoding](/guide/loading-data#encodings), such as Windows-1250, into UTF-8 before you `add()` it.

## Good to know

- The tables are gone after a reload, unless you [keep the database](/guide/persistence).
- When a new file replaces the table `sales`, resources that use [`table('sales')`](/guide/queries#table) run again.
- DuckDB reads a file part by part, from where it is. So only the table takes memory.
- An empty file is an `'error'`, and the table that it would replace stays.
- When a row in a CSV file is shorter than the others, its missing columns are `NULL`.
- DuckDB gets its Parquet and JSON readers from `extensions.duckdb.org`, or from [your own site](/guide/self-hosting#extensions), when it first needs them. CSV needs no download.
- In Playwright E2E tests, use `page.waitForEvent('filechooser')` instead of `locator('input[type="file"]').setInputFiles()`, because `DkDropzone.open()` creates a detached `<input type="file">` on click.

## Headless: dkDropzone {#headless-dkdropzone}

It takes the files and checks them. The rest is yours:

<Example name="components/dropzone" live />

| Input or output | What it is for                                                                                                       |
| --------------- | -------------------------------------------------------------------------------------------------------------------- |
| `(dropped)`     | The files that it takes (`readonly File[]`)                                                                          |
| `(rejected)`    | The files that it does not take (`readonly RejectedFile[]`), each with a `reason`: `'type'`, `'size'` or `'count'`   |
| `[accept]`      | The file types (dotfiles without a base name, such as `.csv`, have no extension and are rejected by extension rules) |
| `[maxSize]`     | The largest file, in bytes                                                                                           |
| `[multiple]`    | `false` for one file at a time                                                                                       |
| `[disabled]`    | Stops drops, clears `data-dragging`, and ignores files chosen in a picker that was already open                      |

`open()` opens the file picker of the browser. While files are over it, the element has a `data-dragging` attribute for your CSS.
