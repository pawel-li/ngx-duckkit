import {
  Signal,
  effect,
  inject,
  signal,
  untracked,
} from '@angular/core';
import { DuckDB } from 'ngx-duckkit';

/**
 * How many milliseconds `isLoading` was true the last time. Loads
 * that also start DuckDB do not count: see {@link startTime}.
 */
export function loadTime(
  isLoading: () => boolean,
): Signal<number | undefined> {
  const duckdb = inject(DuckDB);
  const elapsed = signal<number | undefined>(undefined);
  let startedAt: number | undefined;

  effect(() => {
    if (isLoading()) {
      if (untracked(duckdb.status) === 'ready')
        startedAt ??= performance.now();
    } else if (startedAt !== undefined) {
      elapsed.set(Math.round(performance.now() - startedAt));
      startedAt = undefined;
    }
  });

  return elapsed.asReadonly();
}

/**
 * How many milliseconds DuckDB took to start: the download, which
 * the browser keeps for the next visit, the worker, and `init`.
 */
export function startTime(): Signal<number | undefined> {
  const duckdb = inject(DuckDB);
  const elapsed = signal<number | undefined>(undefined);
  let startedAt: number | undefined;

  effect(() => {
    const status = duckdb.status();
    if (status === 'loading') {
      startedAt ??= performance.now();
    } else if (status === 'ready' && startedAt !== undefined) {
      elapsed.set(Math.round(performance.now() - startedAt));
      startedAt = undefined;
    }
  });

  return elapsed.asReadonly();
}
