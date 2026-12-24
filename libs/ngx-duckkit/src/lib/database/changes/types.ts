/** What came of merging changes into a table. */
export interface MergedChanges {
  /** Whether a row of the table is different now. */
  readonly changed: boolean;
  /** The highest version among the changes. */
  readonly since: string | undefined;
}
