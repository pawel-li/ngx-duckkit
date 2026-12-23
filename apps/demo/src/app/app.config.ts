import {
  ApplicationConfig,
  provideBrowserGlobalErrorListeners,
} from '@angular/core';
import {
  QueryClient,
  provideTanStackQuery,
} from '@tanstack/angular-query';
import { provideDuckDB } from 'ngx-duckkit';
import { seedOrders } from './demo/seed';

export const appConfig: ApplicationConfig = {
  providers: [
    provideBrowserGlobalErrorListeners(),
    // seedOrders() runs once, before the first query.
    provideDuckDB({ init: seedOrders }),
    // Only for the example with TanStack Query.
    provideTanStackQuery(() => new QueryClient()),
  ],
};
