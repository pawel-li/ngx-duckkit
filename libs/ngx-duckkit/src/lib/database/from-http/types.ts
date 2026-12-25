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
}
