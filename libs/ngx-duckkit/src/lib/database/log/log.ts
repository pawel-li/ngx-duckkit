import { isDevMode } from '@angular/core';
import { messageOf } from '../../core/errors/errors';
import { ArrowTable } from '../../core/rows/types';
import { SqlQuery } from '../../core/sql/types';
import { abortable } from '../../core/tasks/tasks';
import { MAX_SHOWN } from './constants';
import { QueryLog, QueryLogEntry } from './types';

/**
 * Shows each query in the console of the browser, with its time, its rows and its values, for the
 * `log` of `provideDuckDB()`. It does nothing in production mode, as the values may be personal
 * data.
 *
 * @example
 * ```ts
 * provideDuckDB({ log: logQueries });
 * ```
 */
export function logQueries(entry: QueryLogEntry): void {
  if (!isDevMode()) return;
  const { query, debugName, rows, waited, took, error } = entry;
  const sql = query.text.replace(/\s+/g, ' ').trim();
  const line = [
    debugName && `${debugName}:`,
    error !== undefined && 'failed,',
    rows !== undefined && `${rows} ${rows === 1 ? 'row' : 'rows'},`,
    `${took.toFixed(1)} ms (waited ${waited.toFixed(1)} ms)`,
    sql.length > MAX_SHOWN ? `${sql.slice(0, MAX_SHOWN)}…` : sql,
    error !== undefined && `\n${messageOf(error)}`,
  ];
  const show = error === undefined ? console.log : console.warn;
  // The line is not the first argument, where the console would read a `%s` in the SQL.
  show(
    '[ngx-duckkit] %s',
    line.filter(Boolean).join(' '),
    ...(query.params.length > 0 ? [query.params] : []),
  );
}

/** Follows one query through DuckDB, for the log. */
export class QueryWatch {
  readonly #log: QueryLog;
  readonly #query: SqlQuery;
  readonly #called: number;
  #began: number | undefined;

  constructor(log: QueryLog, query: SqlQuery, called: number) {
    this.#log = log;
    this.#query = query;
    this.#called = called;
  }

  /** DuckDB gets the query now. */
  begin(): void {
    this.#began = performance.now();
  }

  /** DuckDB does not run it after all. */
  cancel(): void {
    this.#began = undefined;
  }

  /**
   * Logs the query once `running` has ended, if it began. Nobody waits for this, so that it cannot
   * change what the query gives.
   */
  follow(
    running: Promise<ArrowTable>,
    debugName: string | undefined,
    hasRows = false,
  ): void {
    const tell = (rows: number | undefined, error?: unknown) => {
      const began = this.#began;
      if (began === undefined) return;
      this.#log.tell({
        query: this.#query,
        debugName,
        rows,
        waited: began - this.#called,
        took: performance.now() - began,
        error,
      });
    };
    void abortable(running, this.#log.ends).then(
      ({ numRows }) => tell(hasRows ? numRows : undefined),
      (error: unknown) => tell(undefined, error),
    );
  }
}
