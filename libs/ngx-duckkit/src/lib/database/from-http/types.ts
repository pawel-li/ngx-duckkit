import { HttpContext, HttpHeaders, HttpParams } from '@angular/common/http';
import { DownloadProgress } from '../../core/progress/types';
import { DuckDBTableFormat } from '../files/types';

/** Options for {@link fromHttp}. */
export interface FromHttpOptions {
  /** The format of the file. Needed when the URL has no extension that gives it, as for an API. */
  readonly format?: DuckDBTableFormat | undefined;
  /**
   * Hears how far the download is, also that of a `refresh()`. Called in an injection context.
   * Without it, `HttpClient` is not asked for progress.
   */
  readonly onProgress?: ((progress: DownloadProgress) => void) | undefined;
  /** Custom HTTP headers for the request. */
  readonly headers?:
    | HttpHeaders
    | Readonly<Record<string, string | string[]>>
    | undefined;
  /** Query parameters appended to the URL. */
  readonly params?:
    | HttpParams
    | Readonly<
        Record<
          string,
          string | number | boolean | readonly (string | number | boolean)[]
        >
      >
    | undefined;
  /** Angular `HttpContext` tokens passed to interceptors. */
  readonly context?: HttpContext | undefined;
  /** Whether to send cookies and credentials with cross-origin requests. */
  readonly withCredentials?: boolean | undefined;
  /** Overrides Angular hydration transfer cache behavior for this request. */
  readonly transferCache?:
    | { readonly includeHeaders?: readonly string[] | undefined }
    | boolean
    | undefined;
}
