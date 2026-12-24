---
description: An SQL editor, a tree of tables and a file upload, for Angular and DuckDB.
---

# Components

Three small packages, for apps where people bring their own data and write their own SQL.

| Package                                              | What it does                                     |
| ---------------------------------------------------- | ------------------------------------------------ |
| [`ngx-duckkit-sql-editor`](/components/sql-editor)   | Edits SQL, runs it, and shows where a mistake is |
| [`ngx-duckkit-schema-tree`](/components/schema-tree) | Shows the databases, tables and columns          |
| [`ngx-duckkit-upload`](/components/upload)           | Turns CSV, Parquet and JSON files into tables    |

Take one, two or all three. Together they make an [SQL workbench](/demo/).

Each one needs the same version of `ngx-duckkit`. `ng update ngx-duckkit` updates all that you have.

## Choose how to use them

1. **Styled.** Import the component from `/ui`. It looks good right away, and takes the colors of your Tailwind theme.
2. **Copied.** Put the code of the component into your app, and change what you like:

   ```bash
   ng generate ngx-duckkit:copy sql-editor --path=src/app/ui
   ```

   You get one file. The names are `sql-editor`, `schema-tree` and `upload`. The behavior still comes from the package, so you still get fixes.

3. **Headless.** Import from the package itself. You get the behavior, the keys and the accessibility. All HTML and CSS is yours.

## Set up the styles {#styles}

The styled and the copied components need [Tailwind CSS 4](https://tailwindcss.com/docs/installation/framework-guides/angular). Add the theme after it:

```css
/* styles.css */
@import 'tailwindcss';
@import 'ngx-duckkit/theme.css';
```

::: details Do you use pnpm?
pnpm keeps packages in another place, so Tailwind does not find their classes. Add a line for each package that you use:

```css
@source '../node_modules/ngx-duckkit-sql-editor';
```

:::

## Change the look {#change-the-colors}

Move the controls. All they change is `--primary` and `--radius`:

<Example name="components/styles" live />

- **Colors and corners** are CSS variables, with the names that Spartan and shadcn use. Set them in `:root` for the whole page, or on any element. A color has another one for the text on it, such as `--primary-foreground`.
- **`class`** changes the component itself, and **`classes`** its parts. They win over the classes that it has.
- **Dark colors** come on inside an element with the class `dark`.
- **For plain CSS**, each part has a `data-slot`: `[data-slot='run'] { … }`.

::: details Does your app have a theme already?
Then leave `theme.css` out. Add the `@source` line for each package, and the colors of the SQL:

```css
@theme inline {
  --color-syntax-keyword: var(--primary);
  --color-syntax-string: green;
  --color-syntax-number: brown;
  --color-syntax-type: purple;
}
```

:::
