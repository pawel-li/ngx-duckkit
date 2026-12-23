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
import { DuckDB, SqlColumn, SqlRow, sql, sqlIdentifier } from 'ngx-duckkit';
import { SchemaNode, databaseSchema } from 'ngx-duckkit-schema-tree';
import { DkSchemaTreeActions, SchemaTree } from 'ngx-duckkit-schema-tree/ui';
import { sqlRunner } from 'ngx-duckkit-sql-editor';
import { SqlEditor } from 'ngx-duckkit-sql-editor/ui';
import { FileUpload } from 'ngx-duckkit-upload/ui';
import { LOOKS } from './looks';
import { ResultsTable } from './results-table';
import { QueryTabs } from './tabs';

/** Rows with the columns they belong to. */
interface Result {
  readonly rows: SqlRow[];
  readonly columns: readonly SqlColumn[];
}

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
  /** Whether a query may have changed which database short names are in. */
  #moved = false;
  /** The tab whose query ran last. */
  readonly #ran = signal<number | undefined>(undefined);
  /** The error, while the query it is about is on show. */
  protected readonly error = computed(() =>
    this.tabs.current().id === this.#ran() ? this.runner.error() : undefined,
  );
  protected readonly editor = viewChild.required(SqlEditor);

  protected readonly lookId = signal(
    new URLSearchParams(location.search).get('look') ?? 'light',
  );
  protected readonly look = computed(
    () => LOOKS.find(({ id }) => id === this.lookId()) ?? LOOKS[0],
  );

  /** The result on show: the last one stays while the next query runs. */
  protected readonly result = linkedSignal<
    { result: Result | undefined; loading: boolean },
    Result | undefined
  >({
    source: () => ({
      result: this.runner.rows.hasValue()
        ? { rows: this.runner.rows.value(), columns: this.runner.columns() }
        : undefined,
      loading: this.runner.rows.isLoading(),
    }),
    computation: ({ result, loading }, previous) =>
      result ?? (loading ? previous?.value : undefined),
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
    const text = `SELECT * FROM ${name(table, this.#moved)};\n`;
    this.tabs.open(text);
    this.run(text);
  }

  protected run(request: Parameters<typeof this.runner.run>[0]): void {
    this.#ran.set(this.tabs.current().id);
    const text = typeof request === 'string' ? request : request.text;
    this.#moved ||= /\b(use|search_path|schema)\b/i.test(text);
    this.runner.run(request);
  }

  protected insert(node: SchemaNode): void {
    this.editor().editor().insert(sqlIdentifier(node.name).text);
  }

  protected async drop(node: SchemaNode): Promise<void> {
    if (!confirm(`Drop the ${node.kind} ${node.name}?`)) return;
    const target = sqlIdentifier(...node.path);
    try {
      await this.duckdb.query(
        node.kind === 'view'
          ? sql`DROP VIEW ${target}`
          : sql`DROP TABLE ${target}`,
      );
    } catch (error) {
      alert(error instanceof Error ? error.message : error);
    }
    this.schema.reload();
  }
}

/** The words that DuckDB takes as a name only in quotes, from its `duckdb_keywords()`. */
const RESERVED = new Set(
  `all analyse analyze and anti any array as asc asof asymmetric at authorization binary both by
  case cast check collate collation column columns concurrently constraint create cross default
  deferrable desc describe distinct do else end except false fetch for foreign freeze from full
  generated glob group having ilike in initially inner intersect into is isnull join lambda lateral
  leading left like limit map natural not notnull null offset on only or order outer overlaps pivot
  pivot_longer pivot_wider placing positional primary qualify references returning right select semi
  show similar some struct summarize symmetric table tablesample then to trailing true try_cast
  union unique unpack unpivot using variadic verbose when where window with`.split(
    /\s+/,
  ),
);

/** The name as a person would write it: without quotes and, unless `full`, the default database. */
function name(path: readonly string[], full: boolean): string {
  const [database, schema, ...rest] = path;
  const short =
    !full && database === 'memory' && schema === 'main' ? rest : path;
  return short
    .map((part) =>
      /^[a-z_]\w*$/.test(part) && !RESERVED.has(part)
        ? part
        : sqlIdentifier(part).text,
    )
    .join('.');
}
