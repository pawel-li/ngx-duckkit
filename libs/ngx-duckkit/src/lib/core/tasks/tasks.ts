import { MAX_DELAY } from './constants';
import { AbortSignals } from './types';

/** Throws the reason of the first of `signals` that has aborted, if any has. */
export function throwIfAborted(signals: AbortSignals): void {
  for (const signal of signals) signal?.throwIfAborted();
}

/** Settles like `promise`, unless one of `signals` aborts first; then rejects with its reason. */
export function abortable<T>(
  promise: Promise<T>,
  signals: AbortSignals,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const listening = new AbortController();
    const onAbort = (reason: unknown) => {
      listening.abort();
      reject(reason);
    };
    for (const signal of signals) {
      if (signal?.aborted) {
        onAbort(signal.reason);
        break;
      }
      signal?.addEventListener('abort', () => onAbort(signal.reason), {
        once: true,
        signal: listening.signal,
      });
    }
    // Also after an abort, so that a promise nobody waits for any more can reject unnoticed.
    promise.then(resolve, reject).finally(() => listening.abort());
  });
}

/** Resolves when `signal` aborts, or at once when it has. */
export function untilAborted(signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve();
      return;
    }
    signal.addEventListener('abort', () => resolve(), { once: true });
  });
}

/** Says with `signal` that something took longer than `ms`, from `begin()` to `end()`. */
export class TimeLimit {
  readonly #ms: number;
  readonly #reason: () => Error;
  readonly #expired = new AbortController();
  #timer: ReturnType<typeof setTimeout> | undefined;

  constructor(ms: number, reason: () => Error) {
    this.#ms = ms;
    this.#reason = reason;
  }

  get signal(): AbortSignal {
    return this.#expired.signal;
  }

  /** Counts from now, also when it did before. */
  begin(): void {
    this.end();
    // A browser takes a longer delay for none at all.
    if (this.#ms > MAX_DELAY) return;
    this.#timer = setTimeout(
      () => this.#expired.abort(this.#reason()),
      this.#ms,
    );
  }

  end(): void {
    clearTimeout(this.#timer);
  }
}

/**
 * Runs tasks one at a time, in order. A task whose signal aborts before its turn is never
 * started; the next one waits until one that has started settles, also after its signal aborts.
 */
export class TaskQueue {
  #last: Promise<unknown> = Promise.resolve();

  run<T>(task: () => Promise<T>, signals: AbortSignals): Promise<T> {
    const result = this.#last.then(() => {
      throwIfAborted(signals);
      return task();
    });
    this.#last = result.catch(() => undefined);
    return abortable(result, signals);
  }
}
