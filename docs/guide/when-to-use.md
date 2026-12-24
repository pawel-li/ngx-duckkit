---
description: Where querying in the browser pays off, and what it costs.
---

# When to use it

ngx-duckkit pays off when people look at the same data in many ways: dashboards, explorers, reports with filters. Each change then runs in the page, with no request to a server. In exchange, it has costs that a server query does not:

- **Start-up.** The first query waits for DuckDB: about 8 MB of WebAssembly to download, then DuckDB starting in a Web Worker and your data loading. The browser caches the download; starting and loading happen again on every page load, though [a database that stays](/guide/persistence) need not load its data again. The [demo](/demo/) shows how long it takes.
- **Size.** Everything you load is downloaded to the browser and held in the tab's memory, which is limited, above all on phones.
- **Everything you load is visible.** Anyone can read every row you load, in DevTools or with a query of their own. Load only data the user may see in full: a `WHERE` clause in the browser is not access control.
- **Freshness.** The data you load is a snapshot. To show newer data, [refresh its table](/guide/loading-data#loading-newer-data). That downloads all of it again, unless your server can give [only what changed](/guide/loading-data#incremental).

If a page shows a single view of the data, or the data is large, filtered per user for permissions, or changes often, query the server instead.
