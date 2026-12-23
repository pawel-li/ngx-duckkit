# Search with pages

A search box that waits for a pause in typing, and pages of five rows. The old rows stay on screen while new ones load.

<LiveExample name="order-search" />

## The code

<<< ../../apps/demo/src/app/examples/order-search.ts

## What to notice

- `debounced()` comes from Angular. Without it every key would send a query.
- `ORDER BY` ends with `id`, so rows with the same date keep their order between pages.
- `keepPrevious: true` holds the last rows while a query runs; without it the list would flash empty.
- `hasValue()` is false until the first rows arrive and after an error, when `value()` would throw.
