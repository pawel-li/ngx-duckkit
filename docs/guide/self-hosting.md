---
description: Serve the DuckDB-WASM files from your own origin.
---

# Serving DuckDB yourself

By default the DuckDB-WASM files come from jsDelivr, the quickest way to start. In production, serve them from your own origin: the files cannot change or go away under you, and a service worker can cache them with the rest of your app for offline use.

In an Angular CLI app, one command sets it up, extensions included:

```bash
ng add ngx-duckkit --self-host
```

It adds DuckDB-WASM and `provideDuckDB()` to the app, unless they are there, and does what follows.

## By hand

Copy the files into your build with an asset entry in `project.json` (Nx) or `angular.json`, and point `provideDuckDB()` at them:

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

## Extensions {#extensions}

DuckDB downloads some of its parts only when a query needs them, from `https://extensions.duckdb.org`, also when you serve the other files yourself:

| Extension | For                                                                        | Size, gzipped |
| --------- | -------------------------------------------------------------------------- | ------------- |
| `parquet` | reading and writing Parquet files                                          | 0.7 MB        |
| `json`    | reading and writing JSON files, and JSON functions                         | 0.2 MB        |
| `icu`     | time zones, such as `AT TIME ZONE`, and sorting by the rules of a language | 1.9 MB        |

CSV needs none. Put them in your app too, and tell DuckDB where they are:

```bash
ng generate ngx-duckkit:extensions parquet,json,icu
```

```ts
provideDuckDB({
  bundles: selfHostedBundles('duckdb/'),
  extensions: 'duckdb/extensions/',
});
```

The command puts the files in `public/duckdb/extensions`, or in another folder with `--path`, and only a query that needs one downloads it. Without names it takes `parquet` and `json`.

::: warning After an upgrade of DuckDB
The files are for one version of DuckDB. Run `ng generate ngx-duckkit:extensions` again after each upgrade of `@duckdb/duckdb-wasm`: it replaces the ones that are there. DuckDB says which file it did not find.
:::

If you leave them where they are, allow `https://extensions.duckdb.org` in `connect-src`.

When an extension does not download, as offline, the query that needs it fails. In some browsers, later ones then fail with an unclear message, such as `table index is out of bounds`, until the page is loaded again; `SqlQueryError` says what it means. Queries that need no extension go on working. To have one there before people go offline, run `LOAD parquet` in `init`.
