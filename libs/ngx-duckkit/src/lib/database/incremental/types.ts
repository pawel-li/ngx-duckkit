import { DuckDBTableSource } from '../tables/types';

/** Options for {@link incremental}. */
export interface IncrementalOptions {
  /**
   * Where the rows come from that changed since the last time. `since` is the highest value of
   * `version` that came from the server, as text: a time as `2026-12-23T10:00:00.000000Z`. It runs
   * in an injection context, as a {@link DuckDBTableLoader} does.
   *
   * Give whole rows, with the columns of the table. An empty array or an empty response means that
   * nothing changed. Rows that did not change do no harm, so the server had better give those
   * with `version >= since` than miss one.
   */
  readonly changes: (since: string) => DuckDBTableSource;
  /** The column, or the columns, that tell the rows apart. */
  readonly key: string | readonly string[];
  /** The column that grows with every change of a row: a number from the server, or a time in UTC. */
  readonly version: string;
  /**
   * The column that marks a row as deleted on the server, with `true`, `1` or a time. Without it,
   * a row that is gone from the server stays until the whole table is loaded again.
   */
  readonly deleted?: string | undefined;
}
