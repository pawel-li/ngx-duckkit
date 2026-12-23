import { DuckDBTableFormat } from '../tables/types';

/** Options for {@link fromHttp}. */
export interface FromHttpOptions {
  /** The format of the file. Needed when the URL has no extension that gives it, as for an API. */
  readonly format?: DuckDBTableFormat;
}
