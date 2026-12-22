import {
  ApplicationRef,
  Type,
  createComponent,
  inputBinding,
} from '@angular/core';
import { createApplication } from '@angular/platform-browser';
import { appConfig } from './app/app.config';
import { LiveExample } from './app/live-example';

/** The components a docs page can show, by the name it gives to `<LiveExample name="…" />`. */
const EXAMPLES: Record<string, () => Promise<Type<unknown>>> = {
  'csv-viewer': () =>
    import('./app/examples/csv-viewer').then((m) => m.CsvViewer),
  notes: () => import('./app/examples/notes').then((m) => m.Notes),
  'order-search': () =>
    import('./app/examples/order-search').then((m) => m.OrderSearch),
  'orders-explorer': () =>
    import('./app/demo/orders-explorer').then((m) => m.OrdersExplorer),
  'revenue-by-region': () =>
    import('./app/examples/revenue-by-region').then((m) => m.RevenueByRegion),
  'sql-editor': () =>
    import('./app/examples/sql-editor').then((m) => m.SqlEditor),
  'sql-playground': () =>
    import('./app/demo/sql-playground').then((m) => m.SqlPlayground),
  'tanstack-orders': () =>
    import('./app/demo/tanstack-orders').then((m) => m.TanStackOrders),
};

/** One application for the whole visit, so DuckDB starts once and not on every docs page. */
let app: Promise<ApplicationRef> | undefined;

/**
 * Shows an example inside `hostElement`, and returns a function that removes it again. The docs
 * call this from `docs/.vitepress/theme/LiveExample.vue`.
 */
export async function mount(
  name: string,
  hostElement: Element,
): Promise<() => void> {
  const load = EXAMPLES[name];
  if (!load) throw new Error(`There is no example named "${name}".`);

  app ??= createApplication(appConfig);
  const [appRef, component] = await Promise.all([app, load()]);
  const ref = createComponent(LiveExample, {
    environmentInjector: appRef.injector,
    hostElement,
    bindings: [inputBinding('component', () => component)],
  });
  appRef.attachView(ref.hostView);
  return () => ref.destroy();
}
