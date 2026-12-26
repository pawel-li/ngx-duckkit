# ngx-duckkit-schema-tree

A tree of the databases, tables and columns in [DuckDB-WASM](https://duckdb.org/docs/stable/clients/wasm/overview), for Angular, with keyboard support and a filter.

**[Documentation](https://pawel-li.github.io/ngx-duckkit/components/schema-tree)** · **[Live demo](https://pawel-li.github.io/ngx-duckkit/demo/)**

```bash
npm install ngx-duckkit-schema-tree ngx-duckkit @duckdb/duckdb-wasm
```

Requires Angular 22 (`^22.0.0`), and [`provideDuckDB()`](https://pawel-li.github.io/ngx-duckkit/guide/getting-started) from ngx-duckkit.

## Usage

```ts
import { databaseSchema } from 'ngx-duckkit-schema-tree';
import { SchemaTree } from 'ngx-duckkit-schema-tree/ui';

@Component({
  selector: 'app-tables',
  imports: [SchemaTree],
  template: `<dk-schema-tree filterable [nodes]="schema.nodes()" />`,
})
export class Tables {
  readonly schema = databaseSchema();
}
```

The tree follows by itself what the SQL editor, an upload, `refresh()` and a query with `changes` do. Pass `databaseSchema({ runner })` to include temp tables from `sqlRunner()`, bind `[(filter)]` to control the filter input, and call `schema.reload()` (or `duckdb.notifyChanged()`) after any other change.

## Make it yours

- **Styled:** `ngx-duckkit-schema-tree/ui` has the component above. It uses your [Tailwind CSS 4 theme](https://pawel-li.github.io/ngx-duckkit/components/#styles) and takes `class` and `classes`.
- **In your language:** `provideSchemaTreeLabels()` [replaces the English words](https://pawel-li.github.io/ngx-duckkit/components/#labels).
- **Copied:** `ng generate ngx-duckkit:copy schema-tree` puts its source in your app, to change as you like.
- **Headless:** `ngx-duckkit-schema-tree` itself has no styles: the `dkTree` directives and `databaseSchema()`.

## License

MIT
