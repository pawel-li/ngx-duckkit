import {
  ApplicationConfig,
  ApplicationRef,
  EnvironmentInjector,
  Type,
  createComponent,
  createEnvironmentInjector,
  inputBinding,
  outputBinding,
  reflectComponentType,
} from '@angular/core';
import { createApplication } from '@angular/platform-browser';
import { appConfig } from './app/app.config';
import { LiveExample, LiveStatus } from './app/live-example';

/**
 * What the docs can run, by the name in `<Example name="…" />`, which is also the file's. Each
 * file exports one component. It shares the database of `app.config.ts`, unless the file also
 * exports an `appConfig` of its own.
 */
const EXAMPLES: Record<string, () => Promise<object>> = {
  'components/cancel': () => import('./app/components/cancel'),
  'components/checked-rows': () => import('./app/components/checked-rows'),
  'components/columns': () => import('./app/components/columns'),
  'components/dropzone': () => import('./app/components/dropzone'),
  'components/editor-labels': () => import('./app/components/editor-labels'),
  'components/file-upload': () => import('./app/components/file-upload'),
  'components/headless-editor': () =>
    import('./app/components/headless-editor'),
  'components/headless-tree': () => import('./app/components/headless-tree'),
  'components/schema-tree': () => import('./app/components/schema-tree'),
  'components/sql-editor': () => import('./app/components/sql-editor'),
  'components/styles': () => import('./app/components/styles'),
  'components/tree-labels': () => import('./app/components/tree-labels'),
  'components/upload-labels': () => import('./app/components/upload-labels'),
  'components/upload-options': () => import('./app/components/upload-options'),
  'demo/orders-explorer': () => import('./app/demo/orders-explorer'),
  'examples/csv-viewer': () => import('./app/examples/csv-viewer'),
  'examples/ngrx-zod': () => import('./app/examples/ngrx-zod'),
  'examples/notes': () => import('./app/examples/notes'),
  'examples/order-search': () => import('./app/examples/order-search'),
  'examples/revenue-by-region': () =>
    import('./app/examples/revenue-by-region'),
  'examples/sql-editor': () => import('./app/examples/sql-editor'),
  'getting-started/orders': async () => ({
    ...(await import('./app/getting-started/app.config')),
    ...(await import('./app/getting-started/orders')),
  }),
  'guide/app-rows': () => import('./app/guide/app-rows'),
  'guide/arrow': () => import('./app/guide/arrow'),
  'guide/by-region': () => import('./app/guide/by-region'),
  'guide/chain': () => import('./app/guide/chain'),
  'guide/changed-rows': () => import('./app/guide/changed-rows'),
  'guide/columns': () => import('./app/guide/columns'),
  'guide/dates': () => import('./app/guide/dates'),
  'guide/debounce': () => import('./app/guide/debounce'),
  'guide/errors': () => import('./app/guide/errors'),
  'guide/european-file': () => import('./app/guide/european-file'),
  'guide/guard': () => import('./app/guide/guard'),
  'guide/http-progress': () => import('./app/guide/http-progress'),
  'guide/keep-previous': () => import('./app/guide/keep-previous'),
  'guide/kept-notes': () => import('./app/guide/kept-notes'),
  'guide/load-function': () => import('./app/guide/load-function'),
  'guide/load-sql': () => import('./app/guide/load-sql'),
  'guide/load-tables': () => import('./app/guide/load-tables'),
  'guide/newer-data': () => import('./app/guide/newer-data'),
  'guide/ngrx-store': () => import('./app/guide/ngrx-store'),
  'guide/one-row': () => import('./app/guide/one-row'),
  'guide/optional-filters': () => import('./app/guide/optional-filters'),
  'guide/pages': () => import('./app/guide/pages'),
  'guide/parse-function': () => import('./app/guide/parse-function'),
  'guide/picked-date': () => import('./app/guide/picked-date'),
  'guide/picked-file': () => import('./app/guide/picked-file'),
  'guide/remove': () => import('./app/guide/remove'),
  'guide/resolver': () => import('./app/guide/resolver'),
  'guide/save-file': () => import('./app/guide/save-file'),
  'guide/search-words': () => import('./app/guide/search-words'),
  'guide/second-tab': () => import('./app/guide/second-tab'),
  'guide/shared-notes': () => import('./app/guide/shared-notes'),
  'guide/show-download': () => import('./app/guide/show-download'),
  'guide/sort-by': () => import('./app/guide/sort-by'),
  'guide/sql-tag': () => import('./app/guide/sql-tag'),
  'guide/store-write': () => import('./app/guide/store-write'),
  'guide/switch-map': () => import('./app/guide/switch-map'),
  'guide/tanstack-query': () => import('./app/guide/tanstack-query'),
  'guide/tanstack-refresh': () => import('./app/guide/tanstack-refresh'),
  'guide/time-limit': () => import('./app/guide/time-limit'),
  'guide/transaction': () => import('./app/guide/transaction'),
  'guide/types': () => import('./app/guide/types'),
  'guide/validate-first': () => import('./app/guide/validate-first'),
  'guide/validate-rows': () => import('./app/guide/validate-rows'),
  'guide/wait-for-value': () => import('./app/guide/wait-for-value'),
  'home/revenue': () => import('./app/home/revenue'),
  'testing/latest-orders': () => import('./app/testing/latest-orders'),
  'testing/region-totals': () => import('./app/testing/region-totals'),
};

/** One application for the whole visit, so that its DuckDB starts once and not on every page. */
let app: Promise<ApplicationRef> | undefined;

/**
 * Shows an example inside `hostElement`, and returns a function that removes it again. The docs
 * call this from `docs/.vitepress/theme/Example.vue`.
 */
export async function mount(
  name: string,
  hostElement: Element,
  onStatus: (status: LiveStatus) => void,
): Promise<() => void> {
  const load = EXAMPLES[name];
  if (!load) throw new Error(`There is no example named "${name}".`);

  // Those that use the styled components of the packages.
  const tailwind = name.startsWith('components/');
  app ??= createApplication(appConfig);
  const [appRef, example] = await Promise.all([
    app,
    load(),
    // LiveExample shows nothing when it cannot load this, so find out here.
    tailwind && import('./app/components/tailwind'),
  ]);
  const own = ownInjector(example, appRef.injector);
  const ref = createComponent(LiveExample, {
    environmentInjector: own ?? appRef.injector,
    hostElement,
    bindings: [
      inputBinding('component', () => componentOf(example)),
      inputBinding('tailwind', () => tailwind),
      outputBinding<LiveStatus>('status', onStatus),
    ],
  });
  appRef.attachView(ref.hostView);
  return () => {
    ref.destroy();
    own?.destroy();
  };
}

function componentOf(example: object): Type<unknown> {
  const component = Object.values(example).find(
    (value) => typeof value === 'function' && reflectComponentType(value),
  );
  if (!component) throw new Error('The example exports no component.');
  return component;
}

function ownInjector(
  example: { appConfig?: ApplicationConfig },
  parent: EnvironmentInjector,
): EnvironmentInjector | undefined {
  return (
    example.appConfig &&
    createEnvironmentInjector(example.appConfig.providers, parent)
  );
}
