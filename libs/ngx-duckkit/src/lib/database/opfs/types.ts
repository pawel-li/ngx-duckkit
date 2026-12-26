/** Options for {@link opfs}. */
export interface OpfsOptions {
  /**
   * Has all tabs of the app use the database at the same time. Without it, only one can, and
   * starting fails with `storage-in-use` in the others.
   *
   * One tab runs DuckDB for all. When it closes, the next one that needs DuckDB starts it again,
   * and queries that only read run there once more. A write that was under way fails with
   * `tab-closed`: it may be done or not. What `refresh()` and queries with `changes` change shows
   * in every tab. `init` runs in each tab, one at a time.
   */
  readonly shared?: boolean | undefined;
}
