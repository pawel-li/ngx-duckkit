---
description: Serve the DuckDB files from your own site.
---

# Serving DuckDB yourself

By default the DuckDB files come from jsDelivr, a public server. That is the quickest way to start.

In production, serve them yourself. Then nobody can change them or take them away, and a service worker can keep them for offline use.

## 1. Copy the files into your build

Add this to the `assets` in `angular.json`, or in `project.json` with Nx:

```json
{
  "glob": "duckdb-{mvp,eh,base,browser-mvp.worker,browser-eh.worker,browser-base.worker}.{wasm,js}",
  "input": "node_modules/@duckdb/duckdb-wasm/dist",
  "output": "duckdb"
}
```

It works for every version: DuckDB 2 calls its files `base`, and earlier versions `mvp` and `eh`.

## 2. Tell ngx-duckkit where they are

```ts
import { provideDuckDB, selfHostedBundles } from 'ngx-duckkit';

provideDuckDB({ bundles: selfHostedBundles('duckdb/') });
```

## Content Security Policy

If your site sends a CSP, allow these:

| Directive     | Your own files              | From jsDelivr                                 |
| ------------- | --------------------------- | --------------------------------------------- |
| `script-src`  | `'self' 'wasm-unsafe-eval'` | `'wasm-unsafe-eval' https://cdn.jsdelivr.net` |
| `worker-src`  | `'self'`                    | `blob:`                                       |
| `connect-src` | `'self'`                    | `https://cdn.jsdelivr.net`                    |

For Parquet or JSON, also allow `https://extensions.duckdb.org` in `connect-src`.

## Parquet and JSON

DuckDB gets its Parquet and JSON readers from `https://extensions.duckdb.org` when a query first needs them, also when you serve the other files yourself. CSV needs no download.

When the browser is offline and the reader is not there yet, that query fails. In some browsers the message is unclear, such as `function signature mismatch`. Other queries still work.
