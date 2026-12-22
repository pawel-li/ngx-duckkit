import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  linkedSignal,
  signal,
  viewChild,
} from '@angular/core';
import { DuckDB, SqlRow, sql, sqlIdentifier } from 'ngx-duckkit';
import { SchemaNode, databaseSchema } from 'ngx-duckkit-schema-tree';
import { DkSchemaTreeActions, SchemaTree } from 'ngx-duckkit-schema-tree/ui';
import { sqlRunner } from 'ngx-duckkit-sql-editor';
import { SqlEditor } from 'ngx-duckkit-sql-editor/ui';
import { FileUpload } from 'ngx-duckkit-upload/ui';
import { LOOKS } from './looks';
import { ResultsTable } from './results-table';
import { QueryTabs } from './tabs';

/** An SQL workbench: files in, tables on the left, queries and results on the right. */
@Component({
  selector: 'app-root',
  imports: [
    DkSchemaTreeActions,
    FileUpload,
    ResultsTable,
    SchemaTree,
    SqlEditor,
  ],
  templateUrl: './workbench.html',
  host: { '[class]': 'look().theme' },
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class Workbench {
  protected readonly LOOKS = LOOKS;
  protected readonly LIMITS = [100, 1000, 10_000];

  protected readonly duckdb = inject(DuckDB);
  protected readonly schema = databaseSchema();
  protected readonly tabs = new QueryTabs();
  protected readonly limit = signal(100);
  protected readonly runner = sqlRunner({ limit: this.limit });
  protected readonly editor = viewChild.required(SqlEditor);

  protected readonly lookId = signal(
    new URLSearchParams(location.search).get('look') ?? 'light',
  );
  protected readonly look = computed(
    () => LOOKS.find(({ id }) => id === this.lookId()) ?? LOOKS[0],
  );

  /** The rows on show: the last ones stay while the next query runs. */
  protected readonly rows = linkedSignal<
    { rows: SqlRow[] | undefined; loading: boolean },
    SqlRow[] | undefined
  >({
    source: () => ({
      rows: this.runner.rows.hasValue() ? this.runner.rows.value() : undefined,
      loading: this.runner.rows.isLoading(),
    }),
    computation: ({ rows, loading }, previous) =>
      rows ?? (loading ? previous?.value : undefined),
  });

  constructor() {
    // What ran may have changed the tables, also when a later statement failed.
    effect(() => {
      const status = this.runner.rows.status();
      if (status === 'resolved' || status === 'error') this.schema.reload();
    });
  }

  protected query(node: SchemaNode): void {
    const table = node.kind === 'column' ? node.path.slice(0, -1) : node.path;
    const text = `SELECT * FROM ${name(table)};\n`;
    this.tabs.open(text);
    this.runner.run(text);
  }

  protected insert(node: SchemaNode): void {
    this.editor().editor().insert(sqlIdentifier(node.name).text);
  }

  protected async drop(node: SchemaNode): Promise<void> {
    if (!confirm(`Drop the ${node.kind} ${node.name}?`)) return;
    const target = sqlIdentifier(...node.path);
    await this.duckdb.query(
      node.kind === 'view'
        ? sql`DROP VIEW ${target}`
        : sql`DROP TABLE ${target}`,
    );
    this.schema.reload();
  }
}

/** The name as a person would write it: without the default database and schema, or quotes. */
function name(path: readonly string[]): string {
  const [database, schema, ...rest] = path;
  const short = database === 'memory' && schema === 'main' ? rest : path;
  return short
    .map((part) => (/^[a-z_]\w*$/.test(part) ? part : sqlIdentifier(part).text))
    .join('.');
}
