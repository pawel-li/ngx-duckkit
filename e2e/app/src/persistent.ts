import {
  ApplicationConfig,
  Component,
  effect,
  inject,
  signal,
} from '@angular/core';
import {
  patchState,
  signalStore,
  withMethods,
  withProps,
  withState,
} from '@ngrx/signals';
import {
  QueryClient,
  injectQuery,
  provideTanStackQuery,
} from '@tanstack/angular-query';
import {
  FlexRender,
  createSortedRowModel,
  injectTable,
  rowSortingFeature,
  sortFn_text,
  tableFeatures,
} from '@tanstack/angular-table';
import {
  DuckDB,
  isDuckkitError,
  opfs,
  fromHttp,
  provideDuckDB,
  selfHostedBundles,
  sql,
  sqlResource,
  toSqlQuery,
} from 'ngx-duckkit';
import { databaseSchema } from 'ngx-duckkit-schema-tree';
import { SchemaTree } from 'ngx-duckkit-schema-tree/ui';
import { sqlRunner } from 'ngx-duckkit-sql-editor';
import { FileUpload } from 'ngx-duckkit-upload/ui';
import { SqlEditor } from './app/ui/sql-editor';

interface Duck {
  name: string;
  price: number;
}

const starts = signal(0);

/** An NgRx store whose rows come from the database in OPFS. */
const DucksStore = signalStore(
  withState({ min: 0 }),
  withProps(({ min }) => ({
    _duckdb: inject(DuckDB),
    _queries: inject(QueryClient),
    ducks: sqlResource<Duck>(
      ({ sql, table }) =>
        sql`SELECT name, price FROM ${table('ducks')} WHERE price >= ${min()} ORDER BY price, name`,
    ),
  })),
  withMethods((store) => {
    const refresh = () => {
      store.ducks.reload();
      return store._queries.invalidateQueries({ queryKey: ['ducks'] });
    };
    return {
      setMin: (min: number) => patchState(store, { min }),
      refresh,
      async add(name: string, price: number) {
        // `ducks` follows by itself, in other tabs too.
        await store._duckdb.query(
          sql`INSERT INTO ducks VALUES (${name}, ${price})`,
          { changes: ['ducks'] },
        );
        await store._queries.invalidateQueries({ queryKey: ['ducks'] });
      },
    };
  }),
);

const features = tableFeatures({
  rowSortingFeature,
  sortedRowModel: createSortedRowModel(),
  sortFns: { text: sortFn_text },
});
const columns = [
  { accessorKey: 'name', header: 'Name' },
  { accessorKey: 'price', header: 'Price' },
];
const NO_DUCKS: Duck[] = [];

/** Everything at once on a database that stays: NgRx, TanStack Query and Table, and the components. */
@Component({
  selector: 'app-root',
  imports: [FileUpload, FlexRender, SchemaTree, SqlEditor],
  providers: [DucksStore],
  template: `
    <p data-testid="status">{{ duckdb.status() }}</p>
    <p data-testid="starts">{{ starts() }}</p>
    <p data-testid="code">{{ code() }}</p>
    <p data-testid="error">{{ message() }}</p>

    <input
      type="number"
      aria-label="Minimum price"
      [value]="store.min()"
      #min
      (input)="store.setMin(min.valueAsNumber)"
    />
    <ul aria-label="Store">
      @for (
        duck of store.ducks.hasValue() ? store.ducks.value() : [];
        track $index
      ) {
        <li>{{ duck.name }} {{ duck.price }}</li>
      }
    </ul>

    <input aria-label="Name" #name />
    <input type="number" aria-label="Price" #price />
    <button type="button" (click)="store.add(name.value, price.valueAsNumber)">
      Add
    </button>
    <button type="button" (click)="store.refresh()">Refresh</button>

    <table>
      <thead>
        @for (group of table.getHeaderGroups(); track group.id) {
          <tr>
            @for (header of group.headers; track header.id) {
              <th>
                <button type="button" (click)="header.column.toggleSorting()">
                  <ng-container *flexRenderHeader="header; let text">{{
                    text
                  }}</ng-container>
                </button>
              </th>
            }
          </tr>
        }
      </thead>
      <tbody>
        @for (row of table.getRowModel().rows; track row.id) {
          <tr>
            @for (cell of row.getAllCells(); track cell.id) {
              <td>
                <ng-container *flexRenderCell="cell; let value">{{
                  value
                }}</ng-container>
              </td>
            }
          </tr>
        }
      </tbody>
    </table>

    <dk-file-upload (imported)="schema.reload()" />
    <dk-schema-tree filterable [nodes]="schema.nodes()" />
    <dk-sql-editor
      [(value)]="text"
      [completion]="schema.completion()"
      [error]="runner.error()"
      [running]="runner.rows.isLoading()"
      (run)="runner.run($event)"
    />
    <pre data-testid="rows">{{ rows() }}</pre>
  `,
})
export class Persistent {
  readonly duckdb = inject(DuckDB);
  readonly store = inject(DucksStore);
  readonly starts = starts;
  readonly text = signal('');
  readonly schema = databaseSchema();
  readonly runner = sqlRunner();

  readonly query = injectQuery(() => ({
    queryKey: ['ducks'],
    queryFn: ({ signal }) =>
      this.duckdb.query<Duck>(sql`SELECT name, price FROM ducks`, { signal }),
    networkMode: 'always',
    retry: false,
    staleTime: Infinity,
  }));
  readonly table = injectTable(() => ({
    features,
    columns,
    data: this.query.data() ?? NO_DUCKS,
  }));

  constructor() {
    // What the editor ran may have changed the tables, and the rows in them.
    effect(() => {
      if (this.runner.rows.status() !== 'resolved') return;
      this.schema.reload();
      void this.store.refresh();
    });
    // For the tests that need more than the page has.
    Object.assign(globalThis, {
      duckdb: this.duckdb,
      run: (text: string) => this.duckdb.query(toSqlQuery(text)),
      save: async (text: string, name: string) =>
        (await this.duckdb.toFile(toSqlQuery(text), name)).text(),
    });
  }

  rows(): string {
    const { rows } = this.runner;
    return rows.hasValue() ? JSON.stringify(rows.value()) : '';
  }

  /** Why DuckDB did not start, for the report of a test that fails. */
  message(): string {
    const error = this.duckdb.error();
    return error ? `${error.message} (${error.cause})` : '';
  }

  code(): string {
    const error = this.store.ducks.error() ?? this.duckdb.error();
    return isDuckkitError(error) ? error.code : '';
  }
}

const params = new URLSearchParams(location.search);
const file = params.get('file') ?? 'app.db';

export const persistentConfig: ApplicationConfig = {
  providers: [
    provideTanStackQuery(() => new QueryClient()),
    provideDuckDB({
      bundles: selfHostedBundles(),
      storage: opfs(file, { shared: params.has('shared') }),
      tables: {
        colors: 'data/colors.csv',
        origins: fromHttp('data/origins.csv'),
      },
      init: async ({ connection }) => {
        await connection.query(
          'CREATE TABLE IF NOT EXISTS ducks (name VARCHAR, price DOUBLE)',
        );
        starts.update((n) => n + 1);
      },
    }),
  ],
};
