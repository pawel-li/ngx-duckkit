import { HttpClient, HttpResponse } from '@angular/common/http';
import { inject } from '@angular/core';
import { formatOf, refusePage } from '../files/files';
import { DuckDBTableLoader } from '../tables/types';
import { FromHttpOptions } from './types';

/**
 * Loads a table through `HttpClient`, so that the app's interceptors, authentication included,
 * apply. For the `tables` of `provideDuckDB()`.
 *
 * @example
 * ```ts
 * provideDuckDB({
 *   tables: { regions: fromHttp('/api/regions', { format: 'json' }) },
 * });
 * ```
 */
export function fromHttp(
  url: string,
  options: FromHttpOptions = {},
): DuckDBTableLoader {
  return async ({ signal, refresh }) => {
    const http = inject(HttpClient);
    const format = options.format ?? formatOf(url);
    const { body, headers } = await new Promise<HttpResponse<ArrayBuffer>>(
      (resolve, reject) => {
        const request = http
          .get(url, {
            observe: 'response',
            responseType: 'arraybuffer',
            // Asks the server whether the browser's copy is still the newest.
            ...(refresh && { cache: 'no-cache' }),
          })
          .subscribe({
            next: resolve,
            error: reject,
            // Nothing came, as when an interceptor returns EMPTY. No effect after a response.
            complete: () => reject(new Error('the request gave no response.')),
          });
        signal.addEventListener('abort', () => request.unsubscribe());
      },
    );
    // A copy, as the bytes move to the worker, and an interceptor may keep the response. A
    // response without a body, such as a 204, has none.
    const data = new Uint8Array(body ? body.slice(0) : []);
    refusePage(url, headers.get('content-type'), data);
    return { data, format };
  };
}
