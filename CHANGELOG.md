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