---
description: Serve the DuckDB files from your own site.
---

# Serving DuckDB yourself

By default the DuckDB files come from jsDelivr, a public server. That is the quickest way to start.

In production, serve them yourself. Then nobody can change them or take them away, and a service worker can keep them for offline use.

In an Angular CLI app, one command does it all:

```bash
ng add ngx-duckkit --self-host
```

If your app already has `provideDuckDB()`, the command tells you which options to add to it. These are its steps, if you want to do them yourself:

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

Your server has to send the `.wasm` file with the type `application/wasm`, as browsers take no other. Most servers do. If something is wrong with the file, the [error](/guide/errors#start-failed) says what.

`ng serve` needs nothing more, neither with your own files nor with those from jsDelivr.

## 3. Add the extensions {#extensions}

Some parts of DuckDB are not in these files. DuckDB gets them from `https://extensions.duckdb.org` when a query first needs them:

| Extension | What needs it                                                            | Gzipped transfer | On-disk size (DuckDB 1 / 2) |
| --------- | ------------------------------------------------------------------------ | ---------------- | --------------------------- |
| `parquet` | reading and writing Parquet files                                        | ~0.7 MB          | 3.2 MB / 3.3 MB             |
| `json`    | reading and writing JSON files, and the JSON functions                   | ~0.2 MB          | 0.8 MB / 1.0 MB             |
| `icu`     | time zones, as in `AT TIME ZONE`, and sorting by the rules of a language | ~1.9 MB          | varies by version           |

CSV needs none. This command puts them into `public/duckdb/extensions` (and prints raw on-disk sizes):

```bash
ng generate ngx-duckkit:extensions parquet,json,icu
```

Then tell ngx-duckkit where they are:

```ts
provideDuckDB({
  bundles: selfHostedBundles('duckdb/'),
  extensions: 'duckdb/extensions/',
});
```

- Take only the ones that you need. Without names, you get `parquet` and `json`.
- On DuckDB 1, both `wasm_eh` and `wasm_mvp` are downloaded; on DuckDB 2, only `wasm_eh`.
- Existing files for the installed DuckDB version are kept unless you pass `--force`.
- To use another folder, add `--path`.
- People download an extension only when one of your queries needs it.

::: info Hosting file size limits
The self-hosted DuckDB `.wasm` bundles themselves are large single files (`33.7–41.3 MB` uncompressed). Some static hosts enforce a lower per-file limit — for example, Cloudflare Pages caps individual assets at 25 MiB — so either serve the `.wasm` files from object storage / a CDN or keep the default jsDelivr bundles there.
:::

::: warning Do this again after an upgrade
The files are for one version of DuckDB. After each upgrade of `@duckdb/duckdb-wasm`, run the command again. It replaces the old files.
:::

## Several threads {#threads}

ngx-duckkit runs DuckDB on one thread, so your app needs no special headers.

DuckDB-WASM also has a build with several threads, called `coi`. **ngx-duckkit does not support it**: with DuckDB 1, which npm installs, it cannot load the [extensions](#extensions) for Parquet and JSON files. Serving them yourself does not help.

Neither `selfHostedBundles()` nor the default files from jsDelivr contain that build. So DuckDB stays on one thread even in a page that is cross-origin isolated for another reason.

The build would also need such a page, made with the [COOP and COEP headers](https://web.dev/articles/coop-coep). They can break sign-in popups, and iframes, images or scripts from other sites. Do not add them for DuckDB.

## Content Security Policy

If your site sends a CSP, allow these:

| Directive     | Your own files              | From jsDelivr                                 |
| ------------- | --------------------------- | --------------------------------------------- |
| `script-src`  | `'self' 'wasm-unsafe-eval'` | `'wasm-unsafe-eval' https://cdn.jsdelivr.net` |
| `worker-src`  | `'self'`                    | `blob:`                                       |
| `connect-src` | `'self'`                    | `https://cdn.jsdelivr.net`                    |

If you do not serve the [extensions](#extensions) yourself, also allow `https://extensions.duckdb.org` in `connect-src`.

## When an extension does not download

This happens when the browser is offline, for example. The query that needs the extension fails.

The message can be unclear, such as `function signature mismatch`. The [`SqlQueryError`](/guide/errors#sqlqueryerror) says what is behind it. Queries that need no extension still work, and your tables stay. Once the extension can download, the query works, without a reload.

To have an extension ready before people go offline, load it in `init`: `LOAD parquet`.
