---
description: When a database in the browser helps, and what it costs.
---

# When to use it

With a database in the page, every filter and every sum is quick. But the data has to get there first.

## A good fit

People look at the same data in many ways:

- dashboards
- reports with filters
- tools to explore data

You load the data once. After that, each change is a query in the page, and nobody waits for a server.

## Not a good fit

Ask your server instead when:

- the page shows the data in one way only
- the data is too large to download
- people may see only some of the rows
- the data changes all the time

## What it costs

- **The start takes time.** The first query waits for a download of about 8 MB, for DuckDB to start, and for your data to load. The browser keeps the download, and you can [show how far it is](/guide/good-to-know#download). The rest happens on every page load, but you can [keep the data](/guide/persistence) too. Each example here shows how long DuckDB took to start for you.
- **It uses memory.** All the data you load is in the memory of the tab. Phones have little of it.
- **People can read everything you load.** They can see it in DevTools, or with a query of their own. A `WHERE` in the browser protects nothing, so load only what the user may see.
- **It is a copy.** The data is as old as your last load. To get newer data, [load it again](/guide/loading-data#loading-newer-data), or [only the rows that changed](/guide/loading-data#incremental).
