---
description: Install ngx-duckkit and run your first query.
---

# Getting started

ngx-duckkit runs [DuckDB](https://duckdb.org), a fast SQL database, inside the browser. Your components get the rows as a normal Angular resource.

You need Angular 22 (`^22.0.0`): any 22.x version, and not yet 23.

It works in apps that compile with `strict`, `exactOptionalPropertyTypes` and `noUncheckedIndexedAccess`: every option also takes `undefined`, as if you had left it out.

::: warning Version 0.x
The API can still change before 1.0.
:::

## 1. Install

```bash
ng add ngx-duckkit
```

This also installs DuckDB, and adds `provideDuckDB()` to your app. Without the Angular CLI, install both yourself:

```bash
npm install ngx-duckkit @duckdb/duckdb-wasm
```

Your app does not start slower. DuckDB downloads only when the first query runs, about 8 MB, and the browser keeps it for the next visit. You can [show how far it is](/guide/good-to-know#download).

## 2. Add the database

`provideDuckDB()` goes into the providers of your app. Its `init` runs once, before the first query. Create your tables there:

<<< ../../apps/demo/src/app/getting-started/app.config.ts

This makes 100 sample rows, so you can start without a file. When you have a file or an API, see [Loading data](/guide/loading-data).

## 3. Show the rows

Press **Live** to run this component in the page:

<Example name="getting-started/orders" files="app.config.ts" />

Move the slider. The query reads `minAmount()`, so it runs again, in your browser. No request goes to a server.

::: tip About the examples
Every example in these docs has a **Live** tab. The code you read is the code that runs. Most of them query one table, `orders`, with 100,000 made-up rows: `id`, `ordered_on`, `region`, `product`, `quantity` and `amount`.
:::

`value()` throws after an error, so the template asks `hasValue()` first. See [When a query fails](/guide/queries#has-value).

::: tip Colours for the SQL in your editor

- **VS Code:** the extension [SQL tagged template literals (syntax only)](https://marketplace.visualstudio.com/items?itemName=frigus02.vscode-sql-tagged-template-literals-syntax-only) colours what is in `` sql`…` ``. Its larger version also checks queries, but for PostgreSQL, so it can complain about DuckDB's SQL.
- **WebStorm:** in **Settings | Editor | Language Injections**, add a [JS Tagged Literal Injection](https://www.jetbrains.com/help/webstorm/language-injection-settings-dialog-js-tagged-literal-injection.html) for the tag `sql`.
  :::

## Next steps

- [When to use it](/guide/when-to-use): what it is good at, and what it costs.
- [Loading data](/guide/loading-data): from a file, your API or SQL.
- [Writing queries](/guide/queries): filters, sorting, writes and more.
- [Examples](/examples/revenue-by-region): complete components to copy.
