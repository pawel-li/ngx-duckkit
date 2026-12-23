## 0.3.2 (2026-12-23)

### 🩹 Fixes

- **ngx-duckkit:** let the first query start from a computed() ([fbb502a](https://github.com/pawel-li/ngx-duckkit/commit/fbb502a))
- **schema-tree:** count rows as numbers with bigint: 'bigint' ([7cc43e7](https://github.com/pawel-li/ngx-duckkit/commit/7cc43e7))
- **schema-tree:** leave what people opened as it was while a filter keeps it open ([de848b2](https://github.com/pawel-li/ngx-duckkit/commit/de848b2))
- **sql-editor:** run every write, also one replaced before its turn, and do not blame a bracket nobody typed ([5622151](https://github.com/pawel-li/ngx-duckkit/commit/5622151))
- **sql-editor:** keep the app's queries out of a transaction in the editor's text ([ca0d318](https://github.com/pawel-li/ngx-duckkit/commit/ca0d318))
- **sql-editor:** do not undo into text the app put in, and quote reserved names in completion ([f88d233](https://github.com/pawel-li/ngx-duckkit/commit/f88d233))
- **sql-editor:** give the editor a connection of its own, so that USE, SET and long queries leave the app alone ([205d858](https://github.com/pawel-li/ngx-duckkit/commit/205d858))
- **sql-editor:** do not hold up the app for a result with an ENUM ([b2c0694](https://github.com/pawel-li/ngx-duckkit/commit/b2c0694))
- **upload:** keep simultaneous imports apart, and never let a disabled dropzone open a file ([ad1572a](https://github.com/pawel-li/ngx-duckkit/commit/ad1572a))
- **upload:** fail an import when the worker crashes, rather than hang with every one after it ([8f4f503](https://github.com/pawel-li/ngx-duckkit/commit/8f4f503))
- **upload:** take any file for accept="*/*" ([e260125](https://github.com/pawel-li/ngx-duckkit/commit/e260125))
- **upload:** find the table that is there when the schema is written in another case ([0898990](https://github.com/pawel-li/ngx-duckkit/commit/0898990))
- **upload:** keep the rows and columns of CSV files whose rows are not all as long ([a3ca16a](https://github.com/pawel-li/ngx-duckkit/commit/a3ca16a))
- **workbench:** quote table names that are SQL keywords ([342d3b1](https://github.com/pawel-li/ngx-duckkit/commit/342d3b1))

### ❤️ Thank You

- pawel-li @pawel-li

## 0.3.1 (2026-12-22)

### 🩹 Fixes

- **schema-tree:** suggest names that work for attached databases, and reload after a worker restart ([2eece00](https://github.com/pawel-li/ngx-duckkit/commit/2eece00))
- **sql-editor:** roll back open transactions, finish writes, and split escape strings and nested comments ([b5f5317](https://github.com/pawel-li/ngx-duckkit/commit/b5f5317))

### ❤️ Thank You

- pawel-li @pawel-li

## 0.3.0 (2026-12-22)

### 🚀 Features

- sqlIdentifier(), a Tailwind theme and a schematic that copies components ([842e2ba](https://github.com/pawel-li/ngx-duckkit/commit/842e2ba))
- ngx-duckkit-sql-editor, an SQL editor connected to DuckDB ([f8fe28c](https://github.com/pawel-li/ngx-duckkit/commit/f8fe28c))
- ngx-duckkit-schema-tree, a tree of tables and columns ([d9b9e3b](https://github.com/pawel-li/ngx-duckkit/commit/d9b9e3b))
- ngx-duckkit-upload, files into DuckDB tables ([5d8e911](https://github.com/pawel-li/ngx-duckkit/commit/5d8e911))

### 🩹 Fixes

- free crashed workers, and stop losing infinite numbers and unnamed fields ([ed2120e](https://github.com/pawel-li/ngx-duckkit/commit/ed2120e))

### ❤️ Thank You

- pawel-li @pawel-li

## 0.2.0 (2026-12-22)

### 🚀 Features

- query DuckDB-WASM from sqlResource() ([3a1fea6](https://github.com/pawel-li/ngx-duckkit/commit/3a1fea6))
- typed errors with codes ([3eda122](https://github.com/pawel-li/ngx-duckkit/commit/3eda122))
- ⚠️  survive worker failures, and refuse unsafe queries and inexact values ([2fde03d](https://github.com/pawel-li/ngx-duckkit/commit/2fde03d))

### ⚠️  Breaking Changes

- survive worker failures, and refuse unsafe queries and inexact values  ([2fde03d](https://github.com/pawel-li/ngx-duckkit/commit/2fde03d))
  sqlResource() and DuckDB.query() no longer take a plain
  string: use the sql tag, or toSqlQuery() for text you trust. Integers beyond
  2^53 - 1 throw SqlResultError unless bigint is 'bigint'. A database returned
  by the instantiate option is no longer terminated.

### ❤️ Thank You

- pawel-li @pawel-li

## 0.1.0 (2026-12-13)

### 🚀 Features

- log from sqlResource() and add CI/CD workflows ([ef04878](https://github.com/pawel-li/ngx-duckkit/commit/ef04878))

### ❤️ Thank You

- pawel