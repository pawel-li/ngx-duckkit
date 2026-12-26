import {
  HttpClient,
  HttpEvent,
  HttpEventType,
  HttpHeaderResponse,
  HttpResponse,
} from '@angular/common/http';
import { Injector, NgZone, inject, runInInjectionContext } from '@angular/core';
import { DownloadProgress } from '../../core/progress/types';
import { formatOf, refusePage } from '../files/files';
import { DuckDBTableLoader } from '../tables/types';
import { FromHttpOptions } from './types';

/**
 * Loads a table through `HttpClient`, so that the app's interceptors, authentication included,
 * apply. For the `tables` of `provideDuckDB()`.
 *
 * `onProgress` hears how far the download is. It is called in an injection context, so it can
 * `inject()` a service of the app. The last call, when the file has arrived, has `total` equal to
 * `loaded`; it is the only one when an interceptor answers by itself. If it throws, the request
 * ends and the table does not load.
 *
 * @example
 * ```ts
 * provideDuckDB({
 *   tables: {
 *     regions: fromHttp('/api/regions', { format: 'json' }),
 *     orders: fromHttp('/api/orders.parquet', {
 *       onProgress: (progress) => inject(Loading).orders.set(progress),
 *     }),
 *   },
 * });
 * ```
 */
export function fromHttp(
  url: string,
  options: FromHttpOptions = {},
): DuckDBTableLoader {
  return async ({ signal, refresh }) => {
    signal.throwIfAborted();
    const http = inject(HttpClient);
    const report =
      options.onProgress && reporter(url, options.onProgress, inject(Injector));
    const format = options.format ?? formatOf(url);
    const transferCache =
      typeof options.transferCache === 'object'
        ? options.transferCache.includeHeaders !== undefined
          ? { includeHeaders: [...options.transferCache.includeHeaders] }
          : {}
        : options.transferCache;
    const get = {
      responseType: 'arraybuffer' as const,
      // Asks the server whether the browser's copy is still the newest.
      ...(refresh && { cache: 'no-cache' as const }),
      ...(options.headers !== undefined && {
        headers: options.headers as Record<string, string | string[]>,
      }),
      ...(options.params !== undefined && {
        params: options.params as Record<
          string,
          string | number | boolean | readonly (string | number | boolean)[]
        >,
      }),
      ...(options.context !== undefined && { context: options.context }),
      ...(options.withCredentials !== undefined && {
        withCredentials: options.withCredentials,
      }),
      ...(transferCache !== undefined && { transferCache }),
    };
    const { body, headers } = await new Promise<HttpResponse<ArrayBuffer>>(
      (resolve, reject) => {
        let thrown = false;
        let settled = false;
        const subscription: { current: { unsubscribe(): void } | undefined } = {
          current: undefined,
        };
        const onAbort = () => {
          finish(() => reject(signal.reason));
          subscription.current?.unsubscribe();
        };
        const finish = (settle: () => void) => {
          if (settled) return;
          settled = true;
          signal.removeEventListener('abort', onAbort);
          settle();
        };
        signal.addEventListener('abort', onAbort, { once: true });
        subscription.current = http
          .get(url, {
            ...get,
            observe: 'events',
            reportDownloadProgress: !!report,
          })
          .subscribe({
            next: (event) => {
              if (thrown || settled) return;
              try {
                report?.(event);
                if (event.type === HttpEventType.Response)
                  finish(() => resolve(event));
              } catch (error) {
                thrown = true;
                finish(() => reject(error));
                // Not at once: an interceptor may answer before there is a `request`.
                queueMicrotask(() => subscription.current?.unsubscribe());
              }
            },
            error: (error: unknown) => finish(() => reject(error)),
            // Nothing came, as when an interceptor returns EMPTY. No effect after a response.
            complete: () =>
              finish(() => reject(new Error('the request gave no response.'))),
          });
        if (settled) subscription.current.unsubscribe();
      },
    );
    // A copy, as the bytes move to the worker, and an interceptor may keep the response. A
    // response without a body, such as a 204, has none.
    const data = new Uint8Array(body ? body.slice(0) : []);
    refusePage(url, headers.get('content-type'), data);
    return { data, format };
  };
}

/** Turns the events of one request into calls of `onProgress`. */
function reporter(
  url: string,
  onProgress: (progress: DownloadProgress) => void,
  injector: Injector,
) {
  const zone = injector.get(NgZone);
  const tell = (loaded: number, total: number | undefined) =>
    zone.run(() =>
      runInInjectionContext(injector, () => onProgress({ loaded, total })),
    );
  let head: HttpHeaderResponse | undefined;
  let wrong = false;
  return (event: HttpEvent<ArrayBuffer>) => {
    if (event.type === HttpEventType.ResponseHeader) head = event;
    else if (event.type === HttpEventType.DownloadProgress) {
      // What comes with an error is not the file.
      if (head && head.status >= 300) return;
      const { loaded, total } = event;
      // Once passed, it is not to be believed again.
      wrong ||=
        total !== undefined &&
        (loaded > total || (!!head && !isTotalOfFile(head, url)));
      tell(loaded, wrong ? undefined : total);
    } else if (event.type === HttpEventType.Response) {
      const size = event.body?.byteLength ?? 0;
      tell(size, size);
    }
  };
}

/**
 * Whether the length that the server gives is that of the file. The `fetch` backend counts the
 * bytes after unpacking, and takes the total from `Content-Length`, which is that of the
 * compressed file. Of another origin, the page sees only the headers that the server allows, so
 * it cannot know that there is no `Content-Encoding`.
 */
function isTotalOfFile(
  { headers, url: answered }: HttpHeaderResponse,
  url: string,
): boolean {
  const encoding = headers.get('content-encoding');
  if (encoding && encoding.toLowerCase() !== 'identity') return false;
  // A server that renders the app has no origin, and sees all headers.
  if (typeof location === 'undefined') return true;
  const { protocol, host } = new URL(answered || url, document.baseURI);
  return (
    (protocol === location.protocol && host === location.host) ||
    !!headers.get('access-control-expose-headers')?.includes('*')
  );
}
