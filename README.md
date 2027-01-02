# ngx-duckkit

Run SQL in the browser from Angular: [DuckDB-WASM](https://duckdb.org/docs/stable/clients/wasm/overview) behind Angular's Resource API. Load your data once, then filter, sort and aggregate it in the page, instead of asking the server again for every view.

[![CI](https://github.com/pawel-li/ngx-duckkit/actions/workflows/ci.yml/badge.svg)](https://github.com/pawel-li/ngx-duckkit/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/ngx-duckkit)](https://www.npmjs.com/package/ngx-duckkit)

> **0.x:** the API may still change before 1.0.

**[Documentation](https://pawel-li.github.io/ngx-duckkit/)** · **[Live demo](https://pawel-li.github.io/ngx-duckkit/demo/)**

<a href="https://pawel-li.github.io/ngx-duckkit/components/sql-editor#check-the-rows">
  <picture>
    <source media="(prefers-reduced-motion: reduce) and (prefers-color-scheme: dark)" srcset="docs/public/clips/sql-editor-dark.png">
    <source media="(prefers-reduced-motion: reduce)" srcset="docs/public/clips/sql-editor-light.png">
    <source media="(prefers-color-scheme: dark)" srcset="docs/public/clips/sql-editor-dark.webp">
    <img alt="In the SQL editor, DuckDB marks a misspelled column. Then Zod finds the row that does not fit the schema." src="docs/public/clips/sql-editor-light.webp">
  </picture>
</a>

## Installation

```bash
ng add ngx-duckkit
```

This also installs DuckDB-WASM and adds `provideDuckDB()` to your app. Without the Angular CLI, install both yourself:

```bash
npm install ngx-duckkit @duckdb/duckdb-wasm
```

Requires Angular 22 (`^22.0.0`).

## Usage

```ts
// app.config.ts: load the data once, before the first query
provideDuckDB({
  tables: { orders: 'https://example.com/orders.parquet' },
});

// any component, service or NgRx SignalStore
readonly minAmount = signal(100);
readonly orders = sqlResource<Order>(
  ({ sql }) => sql`SELECT * FROM orders WHERE amount >= ${this.minAmount()} ORDER BY amount DESC`,
);
```

`sqlResource()` returns a regular Angular `ResourceRef` and runs the query again, in the browser, whenever a signal it reads changes. The query function receives the `sql` tag, which puts every value in safely, so one import is enough. The [documentation](https://pawel-li.github.io/ngx-duckkit/) covers the whole API, with examples.

## Packages

| Package                                                                       | What it does                                                                                                     |
| ----------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| [`ngx-duckkit`](libs/ngx-duckkit/README.md)                                   | `sqlResource()`, `tableResource()`, `DuckDB`, `fromHttp()`, `incremental()`, `opfs()`, `toFile()`, CSV options   |
| [`ngx-duckkit/testing`](https://pawel-li.github.io/ngx-duckkit/guide/testing) | `provideDuckDBTesting()` for real DuckDB in Node, and `provideDuckDBStub()` to answer queries without DuckDB     |
| [`ngx-duckkit-sql-editor`](libs/sql-editor/README.md)                         | Headless `dkEditor` + `sqlRunner()`, and styled `<dk-sql-editor>` with highlighting, completion, and error marks |
| [`ngx-duckkit-schema-tree`](libs/schema-tree/README.md)                       | Headless `dkTree` + `databaseSchema()`, and styled `<dk-schema-tree>` with filtering and keyboard navigation     |
| [`ngx-duckkit-upload`](libs/upload/README.md)                                 | Headless `dkDropzone` + `fileImports()`, and styled `<dk-file-upload>` for CSV, TSV, Parquet, and JSON files     |

Key capabilities:

- **Reactive tables and data loading:** `tableResource()` turns picked files, queries, or app row arrays into scoped temporary tables; `fromHttp()` loads tables via `HttpClient` with progress and request options; `incremental()` merges server deltas on `refresh()`; `DuckDB.lastLoadedAt()` and `DuckDB.isRefreshing()` track load state; typed [CSV options](https://pawel-li.github.io/ngx-duckkit/guide/loading-data#csv) handle custom delimiters, decimal separators, encodings, and rejected rows.
- **Queries, transactions, and errors:** `sql.join()`, `SqlResourceRef.safeValue`, atomic `DuckDB.transaction()` with post-commit notifications, `DuckDB.notifyChanged()`, and cross-realm error guards (`isDuckkitError`, `isSqlQueryError`, `isDuckDBStartError`, `isSqlResultError`, `isSqlRowValidationError`).
- **Persistence and export:** `opfs()` keeps the database across reloads (for one tab or shared across tabs with DuckDB 2), and `toFile()` (on both `DuckDB` and `sqlRunner()`) exports query results as CSV, TSV, Parquet, JSON, or JSON Lines.

## Development

This repository is an [Nx](https://nx.dev) workspace:

| Path               | Contents                                                                           |
| ------------------ | ---------------------------------------------------------------------------------- |
| `libs/ngx-duckkit` | The library: DuckDB as a resource. Its `README.md` is the npm page                 |
| `libs/sql-editor`  | `ngx-duckkit-sql-editor`: edits and runs SQL                                       |
| `libs/schema-tree` | `ngx-duckkit-schema-tree`: shows tables and columns                                |
| `libs/upload`      | `ngx-duckkit-upload`: turns files into tables                                      |
| `docs`             | The documentation site, built with [VitePress](https://vitepress.dev)              |
| `apps/demo`        | The live examples in the docs: Angular components that the docs pages load and run |

`apps/demo` imports `ngx-duckkit` straight from `libs/ngx-duckkit/src` (path alias in `tsconfig.base.json`), so the examples always run the current library code. It has no page of its own: `nx build demo` writes a module to `docs/public/live`, and `<Example name="…" />` in a docs page [shows the code of a component and runs it](#the-docs-and-their-live-examples).

`apps/workbench` is the SQL workbench on the docs' demo page: the three component packages in one app, with five styles. It builds to `docs/public/workbench`.

`apps/strict-app` has no page. Its `test` compiles against the built packages with the strictest flags of TypeScript, and its `build` has a budget that fails when `sql` alone brings more of the library with it.

[ROADMAP.md](ROADMAP.md) lists what could come next, and what to read for it.

### Architecture

```mermaid
flowchart TB
  subgraph apps[Apps, not published]
    workbench[apps/workbench<br/>SQL workbench]
    demo[apps/demo<br/>examples in the docs]
  end
  subgraph components[Component packages: /ui on top of a headless entry]
    editor[ngx-duckkit-sql-editor<br/>dkEditor, sqlRunner]
    tree[ngx-duckkit-schema-tree<br/>dkTree, databaseSchema]
    upload[ngx-duckkit-upload<br/>dkDropzone, fileImports]
  end
  subgraph core[ngx-duckkit]
    resource[resource: sqlResource] --> database[database: DuckDB service] --> plain[core: sql tag, rows, schema, errors]
  end
  workbench --> editor & tree & upload
  demo --> resource
  editor & tree & upload --> core
  database --> worker[DuckDB-WASM in a Web Worker]
```

A component package imports only `ngx-duckkit`, never another component package, and lint checks it. An app connects them: `databaseSchema().completion()` goes into the editor, and the tree follows the editor and the upload by itself, as both tell `DuckDB` what they change.

Each component package has the same shape:

| Path      | Holds                                                                                        |
| --------- | -------------------------------------------------------------------------------------------- |
| `src/lib` | The headless part, published as the package itself: directives, functions, no styles         |
| `ui/src`  | The Tailwind component, published as `/ui`, and as source for `ng generate ngx-duckkit:copy` |

`ui/src` may import the headless part only by the package's name, so that a copy works in any app. Lint checks that too. The theme is in `libs/ngx-duckkit`, and so are the schematics: `ng add`, `extensions` and `copy`.

### Layout of libs/ngx-duckkit

`libs/ngx-duckkit/src/lib` has three layers, and each module has its own folder in one of them, named after it:

```
src/
  index.ts               the public API: everything exported to npm is listed here
  lib/
    resource/            what components call
      sql-resource/      sqlResource(), the Angular resource
      table-resource/    tableResource(), a table that lives as long as a component
      keep-previous/     a resource that holds its last value while loading
    database/            DuckDB-WASM inside Angular
      duckdb/            the DuckDB service and provideDuckDB()
      refresh/           DuckDB.refresh(), which loads one of the tables again
      session/           the type of what the service needs of a DuckDB that has started
      to-file/           DuckDB.toFile(), which gives the rows of a query as a file
      from-http/         fromHttp(), a table through HttpClient
      incremental/       incremental(), which merges the rows that changed on the server into a table
      tables/            loads the tables given to provideDuckDB()
      loads/             notes when each of those tables was loaded, and up to which version
      opfs/              opfs(), which keeps the database after a reload
      instantiate/       starts DuckDB-WASM in a Web Worker
      tabs/              has the tabs of an app share the database of opfs()
      row-csv/           writes the rows of an app as CSV, for DuckDB to read
      csv/               the options for CSV files, and the rows that DuckDB leaves out
      catalog/           names of tables, schemas and columns
      files/             the file formats, and gives DuckDB a file while it reads it
      statements/        runs settings for the whole database
      log/               tells the app what DuckDB runs
      errors/            the errors for a start or a query that fails
    core/                plain TypeScript: no Angular, no DuckDB-WASM
      sql/               the sql`` tag, and what DuckDB gets for the values in a query
      rows/              turns DuckDB's Arrow results into plain objects
      tasks/             aborts and queues promises
      progress/          how far a download is
      errors/            the base error class and every error code
      schema/            checks rows with a Standard Schema, a parse method or a function
  testing/               helpers for this repository's specs: spies, stand-in schemas (not published)
testing/src/             `ngx-duckkit/testing`, for the tests of apps: DuckDB in Node, and a stub
```

A layer imports only from the layers below it: `resource` → `database` → `core`. The folders of `database/` are in order too, as listed here: each imports only from those below it, so that they never need each other in a circle.

A query runs through the layers in that order: `sqlResource()` hands its query function the `sql` tag to build it with, `DuckDB` runs it in the worker, `rows` turns the result into plain objects, and `schema` checks them when a parser is given.

Inside a folder:

| File             | Holds                                                         |
| ---------------- | ------------------------------------------------------------- |
| `<name>.ts`      | The code: functions, classes and the services Angular injects |
| `types.ts`       | Every type and interface the module declares, exported or not |
| `constants.ts`   | Every module-level constant (a `const` that isn't a function) |
| `<name>.spec.ts` | Its tests, which may declare their own types and constants    |

A folder only has `types.ts` or `constants.ts` when it needs one. `npm run lint` enforces this layout (the `no-restricted-syntax` and `no-restricted-imports` blocks in [libs/ngx-duckkit/eslint.config.mjs](libs/ngx-duckkit/eslint.config.mjs)). It reports:

- a type, interface or constant declared outside its folder's `types.ts` or `constants.ts`
- an `enum` anywhere: use a union type instead
- code in `types.ts`, or functions and classes in `constants.ts`
- a file that is not inside a module folder of `core/`, `database/` or `resource/`, or that is in a folder of `database/` without a place in the order
- an import that goes up a layer: `database/` importing from `resource/`, or `core/` importing from either
- an import that goes up inside `database/`, from a folder to one above it
- an `@angular/*` or `@duckdb/*` import in `core/`

The order of `database/` is the list `DATABASE_FOLDERS` in that file, from the bottom up. A new folder needs a place in it.

Specs are exempt from the declaration and import rules, so a test can use whatever it needs.

### Running it locally

You need Node.js 24 or newer. It ships npm 11, which `package-lock.json` needs; npm 10 rejects it.

```bash
# Install exactly the versions in package-lock.json
npm ci
```

#### The docs and their live examples

```bash
# Builds the examples, then serves the docs with live reload
npm run docs

# In a second terminal, while you edit apps/demo or the library: rebuilds the examples on
# every change. Reload the page to see it.
npm run watch:examples

# The workbench by itself, with live reload
npx nx serve workbench

# The site as GitHub Pages serves it
npm run build:docs
npm run preview:docs
```

Every example in the docs has two tabs: its code, and the same code running. Both come from one component in `apps/demo/src/app`, so what people read always compiles. To add an example:

1. Write the component, for example `apps/demo/src/app/guide/by-region.ts`.
2. Add its name to `EXAMPLES` in `apps/demo/src/main.ts`.
3. Put `<Example name="guide/by-region" />` on a line of its own in the page.

If a file is missing, or the name is not in `EXAMPLES`, the docs do not build.

- To show only a part of the file first, put `// #region docs` and `// #endregion docs` around it. In a template, use `<!-- #region docs -->`. The rest of the file is one click away.
- `live` opens the card on the running version. `files="orders.store.ts"` adds more files. All attributes are explained in `docs/.vitepress/examples.ts`.
- An example shares the database of `app.config.ts`, unless its file exports an `appConfig` of its own.
- The examples need no classes, as `docs/.vitepress/theme/live-example.css` styles plain HTML. Prettier keeps their lines short enough for the page.
- The clip on the home page, and at the top of this file, is a recording of `components/checked-rows`. When the example or the editor looks different, record it again: `docs/.vitepress/record-clip.mjs` says how.

The first query downloads DuckDB-WASM (about 8 MB) from jsDelivr, so the examples need a network connection the first time. DuckDB keeps running as you move between docs pages.

What is in `apps/demo/src/app`:

| File                                                     | What it does                                                          |
| -------------------------------------------------------- | --------------------------------------------------------------------- |
| `home/*`, `getting-started/*`, `guide/*`, `components/*` | The examples on the pages with these names                            |
| `examples/*`                                             | The components on the docs' example pages                             |
| `testing/*`                                              | The components on the docs' Testing page, with their tests            |
| `demo/orders.store.ts`                                   | NgRx SignalStore: filters in state, two `sqlResource`s that read them |
| `demo/orders-explorer.*`                                 | The filters, totals, bars and table on top of the store               |
| `demo/seed.ts`                                           | `seedOrders()`: makes the 100,000 orders with SQL, in the page        |
| `app.config.ts`                                          | The database that most examples share                                 |
| `live-example.ts`                                        | Shows one example, and tells its card how DuckDB is doing             |

#### Tests

The unit tests run real SQL. `libs/ngx-duckkit/testing` starts DuckDB-WASM's Node build, which needs no Web Worker, and wraps it in the async API the library uses, so the specs need no browser. It is published as `ngx-duckkit/testing`; this repository's specs add spies to it, in `libs/ngx-duckkit/src/testing/node-duckdb.ts`. For what happens while a query runs, that file also starts DuckDB in a thread of Node.

That package also has `provideDuckDBStub()`, which runs no SQL. `stub-parity.spec.ts` takes the same steps with it and with a real DuckDB, and compares them.

```bash
# Every project's unit tests (Vitest)
npm test

# Only the library's tests
npx nx test ngx-duckkit

# One spec file
npx nx test ngx-duckkit --include='**/sql-resource.spec.ts'

# Only tests whose name matches a pattern
npx nx test ngx-duckkit --filter='sqlResource'

# Run again on every file change
npx nx test ngx-duckkit --watch
```

Nx caches test, lint and build results and replays them when nothing changed; add `--skip-nx-cache` to force a real run.

#### Browser tests

The unit tests cannot cover the Web Worker, so `e2e` does. It packs every library, installs them in a clean Angular app outside this workspace, copies a component into it, and runs that app in Chromium, Firefox and WebKit: queries, a worker that crashes or does not load, files, keys and the SQL editor. It also tests the workbench, with an accessibility check of each style. And it runs every example in the built docs.

The app is built a second time with DuckDB 2, the pre-release that `opfs()` needs. There it also tests what stays after a reload, and several tabs with one database.

```bash
# Once: download the browsers
npx playwright install chromium firefox webkit

npm run e2e
```

#### Lint and build

```bash
# ESLint for every project; for the library this also checks package.json against its imports
npm run lint

# Build the libraries into dist/libs, the folders published to npm
npm run build

# What CI runs on every pull request, besides the browser tests
npx nx run-many -t lint test build
npm run build:docs
```

CI then installs DuckDB 2, and runs all unit tests again: see [ci.yml](.github/workflows/ci.yml).

#### Trying the built library in another app

```bash
# Build, then pack dist/libs/ngx-duckkit into ngx-duckkit-<version>.tgz
npm run build
cd dist/libs/ngx-duckkit && npm pack

# In the other Angular 22 app: install the tarball and the DuckDB peer dependency
npm install /path/to/ngx-duckkit-<version>.tgz @duckdb/duckdb-wasm
```

A tarball installs like a published package. `npm link` can make the other app load this workspace's copy of `@angular/core` as well as its own, which breaks dependency injection.

## Releasing

Releases use [Nx Release](https://nx.dev/features/manage-releases). The four packages share one version, and each release is tagged `vX.Y.Z`. The next version comes from [Conventional Commits](https://www.conventionalcommits.org). While the version is `0.x`, `feat:` and `fix:` bump the patch number and breaking changes bump the minor; from 1.0 on, normal semver applies.

The component packages use what is inside `ngx-duckkit`, so each needs exactly the version that it was released with. The release writes that version into their `peerDependencies`, and `ng update ngx-duckkit` updates all the packages that an app has.

```bash
npm run release              # build, bump the version, update CHANGELOG.md, commit and tag
git push origin main vX.Y.Z  # the new tag starts the Publish workflow, which publishes to npm
```

Add `-- --dry-run` to preview a release without changing anything.

### CI/CD

| Workflow      | Runs on                            | What it does                                                                                                     |
| ------------- | ---------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `ci.yml`      | pull requests, pushes to `main`    | Lints, tests and builds every project and the docs, tests again on DuckDB 2, and runs the browser tests          |
| `publish.yml` | `v*` tags, or run by hand on a tag | Checks that the tag matches the package versions, tests the packages in browsers, then publishes the four to npm |
| `docs.yml`    | pushes to `main`                   | Builds the docs with their live examples and deploys them to GitHub Pages                                        |

`publish.yml` has two jobs: `verify` (tests and builds) and `publish`. The `publish` job skips versions that are already on npm, so if it fails, fix the cause and rerun only that job:

```bash
gh run list --workflow Publish --limit 1   # find the run id
gh run rerun <run-id> --failed
```

### One-time setup

1. **GitHub Pages:** in the repository settings, open **Pages** and set **Source** to **GitHub Actions**.
2. **npm token:** the Publish workflow tries [trusted publishing](https://docs.npmjs.com/trusted-publishers) first, and falls back to an npm token in the `NPM_TOKEN` repository secret. The token is needed for now: npm rejects the GitHub OIDC tokens of repositories created after 2026-07-15, like this one ([npm/cli#9969](https://github.com/npm/cli/issues/9969)), and new packages can't have a trusted publisher before their first version exists anyway.
   1. On npmjs.com, open **Access Tokens** → **Generate New Token** → **Granular Access Token**.
   2. Give it **Read and write** permission for **All packages** (so it can create the component packages on their first release), and tick **Bypass two-factor authentication**.
   3. Save it as a repository secret (the command asks for the value):

      ```bash
      gh secret set NPM_TOKEN --repo pawel-li/ngx-duckkit
      ```

   Granular tokens expire, so renew the secret when yours does. npm plans to stop direct publishing with 2FA-bypass tokens on 2027-02-28; by then, use trusted publishing (step 3).

3. **Trusted publishing** (optional while npm/cli#9969 is open), for each of the four packages once it exists on npm: on npmjs.com, open the package's **Settings**, add a trusted publisher for GitHub Actions (repository `pawel-li/ngx-duckkit`, workflow `publish.yml`) and allow `npm publish`. Or use the CLI (npm 11.15+):

   ```bash
   npm trust github ngx-duckkit --file publish.yml --repo pawel-li/ngx-duckkit --allow-publish
   ```

   Once trusted publishing works for every package, you can delete the `NPM_TOKEN` secret.

After that, every release is `npm run release` followed by a push of `main` and the new tag.

## License

[MIT](LICENSE)
