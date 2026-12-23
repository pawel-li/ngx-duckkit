---
description: Serve the DuckDB-WASM files from your own origin.
---

# Serving DuckDB yourself

By default the DuckDB-WASM files come from jsDelivr, the quickest way to start. In production, serve them from your own origin: the files cannot change or go away under you, and a service worker can cache them with the rest of your app for offline use. Copy them into your build with an asset entry in `project.json` (Nx) or `angular.json`, and point `provideDuckDB()` at them:

```json
{
  "glob": "duckdb-{mvp,eh,base,browser-mvp.worker,browser-eh.worker,browser-base.worker}.{wasm,js}",
  "input": "node_modules/@duckdb/duckdb-wasm/dist",
  "output": "duckdb"
}
```

```ts
provideDuckDB({ bundles: selfHostedBundles('duckdb/') });
```

The pattern takes the files of whichever DuckDB-WASM you have: DuckDB 2 names them `base`, the versions before it `mvp` and `eh`.

## Content Security Policy

Allow `'wasm-unsafe-eval'` in `script-src`, so that DuckDB can compile. Self-hosted, the worker starts from your own origin, so `'self'` covers the rest. From jsDelivr, the worker starts from a `blob:` URL, as browsers start workers only from the page's origin: also allow `blob:` in `worker-src`, and `https://cdn.jsdelivr.net` in `script-src` and `connect-src`.

## Parquet and JSON

DuckDB downloads its Parquet and JSON readers from `https://extensions.duckdb.org` the first time a query needs them, also when you serve the other files yourself. If you use those formats, allow that origin in `connect-src`. CSV needs no download. Offline, a query that needs a reader DuckDB has not downloaded yet fails, in some browsers with an unclear message such as `function signature mismatch`; other queries go on working.
