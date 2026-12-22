# Filters shared by several queries

Two queries share one `WHERE` clause. A helper takes the `sql` tag, so each query passes in its own, and moving the slider runs both again.

<a href="/ngx-duckkit/demo/#revenue-by-region" target="_self">Try it live</a>

<<< ../../apps/demo/src/app/examples/revenue-by-region.ts

## What to notice

- The fragment is inlined with its parameters: the value is bound, never pasted into the text.
- `count(*)` and `sum()` arrive as plain numbers.
- `defaultValue: []` gives `value()` a list from the start, so the template needs no check.
