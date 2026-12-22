---
layout: home
hero:
  name: ngx-duckkit
  text: SQL in the browser, for Angular
  tagline: Load your data once. Then filter, sort and aggregate it in the page with DuckDB, behind a regular Angular resource.
  actions:
    - theme: brand
      text: Get started
      link: /guide/getting-started
    - theme: alt
      text: Live demo
      link: /demo/
features:
  - title: A regular resource
    details: sqlResource() returns Angular's ResourceRef. The query runs again when a signal it reads changes.
    link: /guide/queries
  - title: Values are bound, not pasted
    details: The sql tag turns every value into a parameter, and a plain string does not compile.
    link: /guide/queries#the-sql-tag
  - title: Plain, typed rows
    details: Rows are plain objects. Check and type them with Zod, Valibot, ArkType or a function.
    link: /guide/validation
  - title: Components for SQL tools
    details: An editor, a schema tree and a file upload, headless or in Tailwind. Copy them into your app to change them.
    link: /components/
---

```ts
readonly minAmount = signal(100);

readonly orders = sqlResource<Order>(
  ({ sql }) => sql`SELECT * FROM orders WHERE amount >= ${this.minAmount()} LIMIT 20`,
);
```
