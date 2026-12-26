import type { DownloadProgress } from 'ngx-duckkit';
import type {
  DuckDBRequestMatch,
  DuckDBTestRefresh,
  DuckDBTestRequest,
} from './types';

/**
 * Finds the queries that wait in a test with `provideDuckDBStub()`, and has DuckDB fail. It works
 * as `HttpTestingController` does for `HttpClient`.
 *
 * A query is open until the test has found it. The ones that were cancelled are open too.
 *
 * @example
 * ```ts
 * afterEach(() => TestBed.inject(DuckDBTestingController).verify());
 * ```
 */
export abstract class DuckDBTestingController {
  /** Gives the open queries that match, which may be none. */
  abstract match(match: DuckDBRequestMatch): DuckDBTestRequest[];

  /**
   * Gives the one open query that matches, and throws when there is none or more than one. It then
   * leaves them open, so `vi.waitFor()` can wait for a query that runs later.
   */
  abstract expectOne(match: DuckDBRequestMatch): DuckDBTestRequest;

  /** Throws when an open query matches. */
  abstract expectNone(match: DuckDBRequestMatch): void;

  /**
   * Gives the open `DuckDB.refresh()` of a table, and throws when there is none. With more than one
   * it gives the oldest.
   */
  abstract expectRefresh(table: string): DuckDBTestRefresh;

  /**
   * Throws when a query or a refresh is still open. Call it after each test. A test that waits for
   * `whenStable()` before it has answered them all runs out of time, and this says which are left.
   */
  abstract verify(options?: { ignoreCancelled?: boolean | undefined }): void;

  /**
   * Has tables change without a query of the app, as another tab or the SQL editor does. Then the
   * queries that name one of them with `table()` run again. Without `tables`, it may be any, and
   * all that name one do.
   */
  abstract changeTables(
    tables?: readonly (string | readonly [string, ...string[]])[],
  ): void;

  /**
   * Sets `DuckDB.download()`, for a test of what a component shows while DuckDB downloads. The first
   * answer ends the download, as `undefined` does. Only while the status is `loading`.
   */
  abstract setDownload(progress: DownloadProgress | undefined): void;

  /**
   * DuckDB does not start. All that waits rejects with one `DuckDBStartError`, `DuckDB.status()` is
   * `error`, and the next query starts it again. Only while the status is `loading`.
   */
  abstract failStart(reason?: string | Error): void;

  /**
   * The worker of DuckDB fails, as when the tab runs out of memory. All that waits rejects with one
   * `worker-failed` error, `DuckDB.status()` is `error`, and the next query starts DuckDB again.
   * Not before the first query.
   */
  abstract failWorker(reason?: string | Error): void;
}
