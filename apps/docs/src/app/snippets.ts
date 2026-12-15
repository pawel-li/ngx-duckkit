// Code shown on the docs page. Kept as strings so Angular does not parse the braces in them.

export const INSTALL = `npm install ngx-duckkit @duckdb/duckdb-wasm`;

export const PROVIDE = `// app.config.ts
import { provideDuckDB } from 'ngx-duckkit';

export const appConfig: ApplicationConfig = {
  providers: [
    provideDuckDB({
      // Runs once, before the first query: download the data a single time.
      init: ({ connection }) =>
        connection.query(\`CREATE TABLE orders AS FROM 'https://example.com/orders.parquet'\`),
    }),
  ],
};`;

export const COMPONENT = `import { sqlResource } from 'ngx-duckkit';

@Component({
  template: \`
    <input type="range" min="0" max="500" #min (input)="minAmount.set(min.valueAsNumber)" />

    @if (orders.hasValue()) {
      @for (order of orders.value(); track order.id) {
        <p>{{ order.product }}: {{ order.amount | currency }}</p>
      }
    } @else if (orders.error()) {
      <p>{{ orders.error()?.message }}</p>
    }
  \`,
})
export class Orders {
  readonly minAmount = signal(100);

  // Runs again, in the browser, whenever minAmount changes. The value is a bound parameter.
  readonly orders = sqlResource<Order>(
    ({ sql }) => sql\`SELECT * FROM orders WHERE amount >= \${this.minAmount()} ORDER BY amount DESC LIMIT 20\`,
  );
}`;

export const SQL_TAG = `sql\`SELECT * FROM orders WHERE region = \${region}\`
// → text: 'SELECT * FROM orders WHERE region = ?', params: [region]

sql\`SELECT * FROM orders WHERE id IN \${[1, 2, 3]}\`
// → 'SELECT * FROM orders WHERE id IN (?, ?, ?)'

const where = sql\`WHERE amount >= \${min}\`;
sql\`SELECT count(*) AS n FROM orders \${where}\`
// fragments are inlined with their parameters`;

export const SIGNAL_STORE = `import { signalStore, withProps, withState, patchState, withMethods } from '@ngrx/signals';
import { sqlResource } from 'ngx-duckkit';

export const OrdersStore = signalStore(
  withState({ region: 'EMEA' }),
  // withProps runs in an injection context, so sqlResource() works as is.
  withProps(({ region }) => ({
    orders: sqlResource<Order>(({ sql }) => sql\`SELECT * FROM orders WHERE region = \${region()}\`),
  })),
  withMethods((store) => ({
    setRegion: (region: string) => patchState(store, { region }),
  })),
);`;

export const NGRX_STORE = `// @ngrx/store: feed selectors into the query...
readonly region = inject(Store).selectSignal(selectRegion);
readonly orders = sqlResource<Order>(({ sql }) => sql\`SELECT * FROM orders WHERE region = \${this.region()}\`);

// ...or query from an effect.
export const loadTotals = createEffect(
  (actions$ = inject(Actions), duckdb = inject(DuckDB)) =>
    actions$.pipe(
      ofType(ordersPageOpened),
      switchMap(() =>
        from(duckdb.query<Totals>('SELECT region, sum(amount) AS revenue FROM orders GROUP BY ALL')).pipe(
          map((totals) => totalsLoaded({ totals })),
          catchError((error) => of(totalsFailed({ error }))),
        ),
      ),
    ),
  { functional: true },
);`;

export const TANSTACK_QUERY = `// app.config.ts
providers: [provideDuckDB(), provideTanStackQuery(() => new QueryClient())],

// orders.ts
import { injectQuery, keepPreviousData } from '@tanstack/angular-query';
import { DuckDB, sql } from 'ngx-duckkit';

export class Orders {
  readonly #duckdb = inject(DuckDB);
  readonly region = signal('EMEA');

  // Cached per region: going back to one shows its rows without running the SQL again.
  readonly orders = injectQuery(() => ({
    queryKey: ['orders', this.region()] as const,
    queryFn: ({ queryKey: [, region], signal }) =>
      this.#duckdb.query<Order>(sql\`SELECT * FROM orders WHERE region = \${region}\`, { signal }),
    staleTime: Infinity,
    placeholderData: keepPreviousData,
  }));
}

// After a write, refetch every orders query:
queryClient.invalidateQueries({ queryKey: ['orders'] });`;

export const SELF_HOST = `// project.json (Nx) or angular.json: copy the DuckDB-WASM files into the build
"assets": [
  {
    "glob": "{duckdb-mvp.wasm,duckdb-eh.wasm,duckdb-browser-mvp.worker.js,duckdb-browser-eh.worker.js}",
    "input": "node_modules/@duckdb/duckdb-wasm/dist",
    "output": "duckdb"
  }
]

// app.config.ts
provideDuckDB({ bundles: selfHostedBundles('duckdb/') })`;
