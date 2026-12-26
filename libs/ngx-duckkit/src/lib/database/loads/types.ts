import { ArrowTable } from '../../core/rows/types';

/** The options of a table that its loads go by. */
export interface LoadOptions {
  readonly maxAge?: number | undefined;
  readonly incremental?: { readonly version: string } | undefined;
}

/** What is known of the last load of a table. */
export interface TableLoad {
  /** When its rows were asked for, in epoch milliseconds. */
  readonly loadedAt: number;
  /** The highest version that came from the server: changes after it are missing. */
  readonly since?: string | undefined;
}

/** Where loads are kept for the next visit. */
export interface LoadsTable {
  /** Its quoted name. */
  readonly name: string;
  readonly query: (text: string) => Promise<ArrowTable>;
}

/** Called when a table's recorded load time changes (or is cleared after replacement failed). */
export type LoadListener = (name: string, loadedAt: number | undefined) => void;
