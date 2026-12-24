import { ArrowTable } from '../../core/rows/types';

/** What is known of the last load of a table. */
export interface TableLoad {
  /** When its rows were asked for, in epoch milliseconds. */
  readonly loadedAt: number;
  /** The highest version that came from the server: changes after it are missing. */
  readonly since?: string;
}

/** Where loads are kept for the next visit. */
export interface LoadsTable {
  /** Its quoted name. */
  readonly name: string;
  readonly query: (text: string) => Promise<ArrowTable>;
}
