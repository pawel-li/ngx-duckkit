---
description: An SQL editor, a schema tree and a file upload for Angular and DuckDB. Headless, or styled with Tailwind.
---

# Components

Three small packages for apps where people bring their own data and write their own SQL. Each works without the others.

| Package                                              | What it does                                                          |
| ---------------------------------------------------- | --------------------------------------------------------------------- |
| [`ngx-duckkit-sql-editor`](/components/sql-editor)   | Edits SQL, runs it, and shows where it went wrong                     |
| [`ngx-duckkit-schema-tree`](/components/schema-tree) | Shows the databases, tables and columns, and helps the editor suggest |
| [`ngx-duckkit-upload`](/components/upload)           | Turns dropped CSV, Parquet and JSON files into tables                 |

Together they make an [SQL workbench](/demo/).

## Three ways to use one

Each package has two entry points, in the way of [Spartan](https://www.spartan.ng) and its brain and helm.

**1. Styled.** Import the component from `/ui`. It takes its colors from your Tailwind theme, `class` for itself and `classes` for its parts:

```html
<dk-sql-editor class="rounded-none" [classes]="{ run: 'bg-emerald-600' }" />
```

**2. Copied.** Put the component's source in your app and change anything:

```bash
ng generate ngx-duckkit:copy sql-editor --path=src/app/ui
```

This gives you one file. It imports only the headless part from the package, so you still get fixes to the behavior.

**3. Headless.** Import from the package itself. You get the behavior, keyboard and accessibility as directives, and write all of the HTML and CSS.

## Set up the styles {#styles}

The styled components need [Tailwind CSS 4](https://tailwindcss.com/docs/installation/framework-guides/angular). Add the theme after it:

```css
/* styles.css */
@import 'tailwindcss';
@import 'ngx-duckkit/theme.css';
```

The theme has two parts: the colors, and a `@source` line that tells Tailwind to look for classes in the packages. pnpm keeps packages elsewhere, so there add the line yourself, for each package you use:

```css
@source '../node_modules/ngx-duckkit-sql-editor';
```

### Change the colors

The colors are CSS variables with the names that Spartan and shadcn use. Set yours after the import, for the page or for any element:

```css
:root {
  --primary: #9a4a26;
  --radius: 0.75rem;
}
```

If your app has such a theme already, leave `theme.css` out. Add only the `@source` lines and the colors of the SQL:

```css
@theme inline {
  --color-syntax-keyword: var(--primary);
  --color-syntax-string: green;
  --color-syntax-number: brown;
  --color-syntax-type: purple;
}
```

A parent with the class `dark` turns on the dark colors.

Each part also has a `data-slot` attribute, for plain CSS: `[data-slot='run'] { … }`.
