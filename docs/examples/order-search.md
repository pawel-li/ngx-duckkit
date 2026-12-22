# Search with pages

A search box that waits for a pause in typing, and pages of five rows. The old rows stay on screen while new ones load.

<a href="/ngx-duckkit/demo/#order-search" target="_self">Try it live</a>

<<< ../../apps/demo/src/app/examples/order-search.ts

## What to notice

- `debounced()` comes from Angular. Without it every key would send a query.
- `ORDER BY` ends with `id`, so rows with the same date keep their order between pages.
- `linkedSignal` holds the previous rows; without it the list would flash empty.
