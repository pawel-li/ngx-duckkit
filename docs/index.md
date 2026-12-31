---
layout: home
hero:
  name: ngx-duckkit
  text: SQL in the browser, for Angular
  tagline: Load your data once. Then filter, sort and add it up in the page, with DuckDB behind a normal Angular resource.
  actions:
    - theme: brand
      text: Get started
      link: /guide/getting-started
    - theme: alt
      text: Live demo
      link: /demo/
features:
  - title: A normal Angular resource
    details: For Angular 22. sqlResource() runs your query again when a signal in it changes. You get value(), error() and isLoading().
    link: /guide/queries
  - title: Safe values
    details: The sql tag sends every value apart from the text. Nobody can change your query with what they type.
    link: /guide/queries#the-sql-tag
  - title: Plain, typed rows
    details: Each row is a plain object. Check and type them with Zod, Valibot, ArkType or a function.
    link: /guide/validation
  - title: Components for SQL tools
    details: An SQL editor, a tree of tables and a file upload. Use them as they are, or bring your own look.
    link: /components/
---

## From SQL to checked rows

DuckDB marks the mistake in the SQL. Then Zod finds the row that is not an order. Both show in one small component, which you can [run yourself](/components/sql-editor#check-the-rows).

<Clip
  name="sql-editor"
  label="A query with a misspelled column runs in the SQL editor, and DuckDB marks the word. With the word right, Zod says that the amount in row 5 is too small. With the amount right too, every row is an order."
/>
