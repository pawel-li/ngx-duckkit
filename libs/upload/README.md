# ngx-duckkit-upload

Drop CSV, Parquet and JSON files on an Angular app, and query them as tables in [DuckDB-WASM](https://duckdb.org/docs/stable/clients/wasm/overview). The files stay in the browser.

**[Documentation](https://pawel-li.github.io/ngx-duckkit/components/upload)** · **[Live demo](https://pawel-li.github.io/ngx-duckkit/demo/)**

```bash
npm install ngx-duckkit-upload ngx-duckkit @duckdb/duckdb-wasm
```

Requires Angular 22 (`^22.0.0`), and [`provideDuckDB()`](https://pawel-li.github.io/ngx-duckkit/guide/getting-started) from ngx-duckkit.

## Usage

```ts
import { FileImport } from 'ngx-duckkit-upload';
import { FileUpload } from 'ngx-duckkit-upload/ui';

@Component({
  selector: 'app-files',
  imports: [FileUpload],
  template: `<dk-file-upload (imported)="show($event)" />`,
})
export class Files {
  show(files: readonly FileImport[]) {} // each has its table and rowCount
}
```

It also reads TSV, `.txt`, `.csv.gz` and JSON Lines by default. With `fileImports({ csv: { delim: ';', decimal_separator: ',' } })`, it takes [typed CSV options](https://pawel-li.github.io/ngx-duckkit/components/upload#csv) and reports rejected rows.

## Make it yours

- **Styled:** `ngx-duckkit-upload/ui` has the component above. It uses your [Tailwind CSS 4 theme](https://pawel-li.github.io/ngx-duckkit/components/#styles) and takes `class` and `classes`.
- **In your language:** `provideFileUploadLabels()` [replaces the English words](https://pawel-li.github.io/ngx-duckkit/components/#labels).
- **Copied:** `ng generate ngx-duckkit:copy upload` puts its source in your app, to change as you like.
- **Headless:** `ngx-duckkit-upload` itself has no styles: the `dkDropzone` directive and `fileImports()`.

## License

MIT
