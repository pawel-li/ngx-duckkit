---
description: A search box and pages, with the filter and the LIMIT in SQL.
---

# Search with pages

A search box, and pages of five rows. The old rows stay until the new ones are here.

<Example name="examples/order-search" live />

## How it works

- `debounced()` comes from Angular. It waits until the user stops typing. Without it, every key sends a query.
- `linkedSignal()` goes back to page 1 when the search changes.
- `ORDER BY` ends with `id`. So rows with the same date keep their order from page to page.
