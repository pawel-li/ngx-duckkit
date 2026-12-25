---
description: Two queries that share one WHERE.
---

# Shared filters

Two queries share one filter. Move the slider, and both run again.

<Example name="examples/revenue-by-region" live />

## How it works

- A function takes the `sql` tag and returns the part that both queries share. Its value stays apart from the text, as always.
- `count(*)` and `sum()` arrive as plain numbers.
- With `defaultValue: []`, `value()` is a list from the start. The template needs no check.
- [`sqlResource.scalar()`](/guide/queries#one-row) gives the count itself, and not a list with one row.
