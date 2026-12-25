/** SQL to run, and where it starts in the editor: not at 0 when only a selection runs. */
export interface SqlRunRequest {
  readonly text: string;
  readonly from: number;
}

/** What went wrong with a query, for the editor to show. */
export interface SqlEditorError {
  readonly message: string;
  /** Where in the editor's text, as a string index from 0. Left out when it is not known. */
  readonly position?: number | undefined;
}

/**
 * The names the editor suggests: tables with their columns, and schemas with their tables.
 * A dot in a name is written `\\.`, as a plain dot separates two levels.
 */
export interface SqlCompletion {
  readonly [name: string]: readonly string[] | SqlCompletion;
}
