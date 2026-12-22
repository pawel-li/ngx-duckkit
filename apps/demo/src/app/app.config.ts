import {
  ApplicationConfig,
  provideBrowserGlobalErrorListeners,
} from '@angular/core';
import { provideRouter } from '@angular/router';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query';
import { provideDuckDB } from 'ngx-duckkit';
import { appRoutes } from './app.routes';
import { seedOrders } from './demo/seed';

export const appConfig: ApplicationConfig = {
  providers: [
    provideBrowserGlobalErrorListeners(),
    provideRouter(appRoutes),
    // DuckDB-WASM loads from jsDelivr on the first query; seedOrders runs once before it.
    provideDuckDB({ init: seedOrders }),
    // Only for the TanStack Query example; sqlResource() needs no provider of its own.
    provideTanStackQuery(() => new QueryClient()),
  ],
};
