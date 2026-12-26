import { DuckDB, SqlQueryError } from 'ngx-duckkit';
import { SqlStatement } from './statements';

/**
 * Finds out whether a text has changed the database, and then tells `DuckDB`, so that what shows
 * its tables follows. Which tables is unknown. Too often does no harm, but a change must not be
 * missed: so any statement that does not only read counts, unless it was undone.
 */
export class ChangeTracker {
  readonly #duckdb: DuckDB;
  /** Says how it went. There once a statement that may change something has started. */
  #end: ((changed: boolean) => void) | undefined;
  /** Whether something has changed for good. */
  #changed = false;
  /** Whether something has changed since the last `BEGIN`, which a `ROLLBACK` can undo. */
  #pending = false;

  constructor(duckdb: DuckDB) {
    this.#duckdb = duckdb;
  }

  /** Runs a statement with `run`, which calls `onStart` when DuckDB is about to get it. */
  async follow<T>(
    { reads, begins, commits, rollsBack }: SqlStatement,
    run: (onStart?: () => void) => Promise<T>,
  ): Promise<T> {
    // A COMMIT only keeps what is there already.
    if (reads || commits) return run();
    if (begins || rollsBack) {
      const result = await run();
      // A COMMIT may have come before a BEGIN, and has kept the rest.
      if (begins) this.#changed ||= this.#pending;
      this.#pending = false;
      return result;
    }
    try {
      const result = await run(() => {
        // Before it runs, for other tabs, as this one may close meanwhile.
        this.#end ??= this.#duckdb.beginChange();
      });
      this.#pending = true;
      return result;
    } catch (error) {
      // DuckDB undoes a statement that it rejects. With any other error, it may have done it.
      if (!isRejected(error)) this.#pending = true;
      throw error;
    }
  }

  /** Ends the text. `undone` says that a transaction was still open, and was rolled back. */
  end(undone: boolean): void {
    this.#end?.(this.#changed || (this.#pending && !undone));
  }
}

function isRejected(error: unknown): boolean {
  return (
    error instanceof SqlQueryError &&
    error.kind !== undefined &&
    error.kind !== 'FATAL'
  );
}
