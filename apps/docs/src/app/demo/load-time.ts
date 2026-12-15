import { Signal, effect, inject, signal, untracked } from '@angular/core';
import { DuckDB } from 'ngx-duckkit';

/**
 * Milliseconds from the moment `isLoading` turns true until it turns false again: how long the
 * page took to show new results. Loads that include starting DuckDB are not timed here; see
 * {@link startTime} for those.
 */
export function loadTime(isLoading: () => boolean): Signal<number | undefined> {
  const duckdb = inject(DuckDB);
  const elapsed = signal<number | undefined>(undefined);
  let startedAt: number | undefined;

  effect(() => {
    if (isLoading()) {
      if (untracked(duckdb.status) === 'ready') startedAt ??= performance.now();
    } else if (startedAt !== undefined) {
      elapsed.set(Math.round(performance.now() - startedAt));
      startedAt = undefined;
    }
  });

  return elapsed.asReadonly();
}

/**
 * Milliseconds DuckDB took to start, from the first query until it was ready: the WebAssembly
 * download (cached after the first visit), starting the worker, and `init`. Every page load
 * waits for this before its first result.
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
