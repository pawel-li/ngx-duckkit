# ngx-duckkit-sql-editor

An SQL editor for Angular, connected to [DuckDB-WASM](https://duckdb.org/docs/stable/clients/wasm/overview): highlighting, completion, and marks where a query went wrong.

**[Documentation](https://pawel-li.github.io/ngx-duckkit/components/sql-editor)** · **[Live demo](https://pawel-li.github.io/ngx-duckkit/demo/)**

[![DuckDB marks a misspelled column in the editor. Then Zod finds the row that does not fit the schema.](https://pawel-li.github.io/ngx-duckkit/clips/sql-editor-light.webp)](https://pawel-li.github.io/ngx-duckkit/components/sql-editor#check-the-rows)

```bash
npm install ngx-duckkit-sql-editor ngx-duckkit @duckdb/duckdb-wasm
```

Requires Angular 22 (`^22.0.0`), and [`provideDuckDB()`](https://pawel-li.github.io/ngx-duckkit/guide/getting-started) from ngx-duckkit.

## Usage

```ts
import { sqlRunner } from 'ngx-duckkit-sql-editor';
import { SqlEditor } from 'ngx-duckkit-sql-editor/ui';

@Component({
  selector: 'app-query',
  imports: [SqlEditor],
  template: `
    <dk-sql-editor [(value)]="text" [error]="runner.error()" [running]="runner.rows.isLoading()" (run)="runner.run($event)" />
    @if (runner.rows.hasValue()) {
      <p>{{ runner.rows.value().length }} rows</p>
    }
  `,
})
export class Query {
  readonly text = signal('SELECT 1 AS n');
  readonly runner = sqlRunner({ limit: () => 100 });
}
```

With `sqlRunner({ timeout: 10_000, keepPrevious: true })`, statements that take more than ten seconds [stop](https://pawel-li.github.io/ngx-duckkit/components/sql-editor#timeout) and previous rows stay visible while loading. `runner.query()` returns the last statement text and `runner.toFile()` exports its full rows (including temp tables). `<dk-sql-editor>` also accepts `[extensions]` and exposes `insert()`, `focus()` and `submit()`.

## Make it yours

- **Styled:** `ngx-duckkit-sql-editor/ui` has the component above. It uses your [Tailwind CSS 4 theme](https://pawel-li.github.io/ngx-duckkit/components/#styles) and takes `class` and `classes`.
- **In your language:** `provideSqlEditorLabels()` [replaces the English words](https://pawel-li.github.io/ngx-duckkit/components/#labels).
- **Copied:** `ng generate ngx-duckkit:copy sql-editor` puts its source in your app, to change as you like.
- **Headless:** `ngx-duckkit-sql-editor` itself has no styles: the `dkEditor` directive and `sqlRunner()`.

## License

MIT
