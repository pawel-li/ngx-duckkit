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