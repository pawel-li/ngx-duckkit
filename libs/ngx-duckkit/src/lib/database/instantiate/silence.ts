import type { AsyncDuckDB } from '@duckdb/duckdb-wasm';
import { workerFailed } from '../errors/errors';
import type { WorkerRequest } from '../tabs/types';
import { SIGN_OF_LIFE, SILENCE_LIMIT } from './constants';

/**
 * Notices that a worker is gone without a word, as when iOS ends one to get its memory back. It
 * asks when the page comes back, with a question that the worker answers at once.
 *
 * A worker says nothing while a query runs, however long that takes, and a wrong verdict costs the
 * tables that are only in memory. So this sees every request, also those of other tabs and of the
 * app itself, and counts only while the worker has nothing to do before the question.
 */
export class SilenceWatch {
  /** The requests without an answer, oldest first, and whether each needs no time. */
  readonly #open = new Map<number, boolean>();
  readonly #ended = new AbortController();
  #db: AsyncDuckDB | undefined;
  #timer: ReturnType<typeof setInterval> | undefined;
  /** Seconds in which the page was visible and ran. */
  #silence = 0;
  /** Whether the page was hidden since the worker was last asked. */
  #wasAway = false;
  #fail: (reason: Error) => void = () => undefined;

  /** Before anything else listens to the worker, which may keep answers to itself. */
  constructor(worker: Worker) {
    const post = worker.postMessage.bind(worker);
    const terminate = worker.terminate.bind(worker);
    worker.postMessage = (request: WorkerRequest, transfer?: object) => {
      const isQuestion = isQuick(request);
      // What the app does when it comes back may be faster than the event is here.
      if (this.#wasAway && !isQuestion) this.#ask();
      post(request, transfer as Transferable[]);
      this.#open.set(request.messageId, isQuestion);
      if (isQuestion) this.#timer ??= setInterval(() => this.#tick(), 1000);
    };
    worker.addEventListener('message', ({ data }) => {
      this.#open.delete(data.requestId);
      this.#silence = 0;
      if (this.#open.size === 0) this.#stop();
    });
    worker.terminate = () => {
      this.#ended.abort();
      this.#stop();
      terminate();
    };
  }

  /** Begins once DuckDB has started. It ends with the worker. */
  start(db: AsyncDuckDB, failing: AbortController): void {
    this.#db = db;
    this.#fail = (reason) => failing.abort(reason);
    const { signal } = this.#ended;
    const look = () => {
      this.#wasAway = document.visibilityState !== 'visible';
      if (!this.#wasAway) this.#ask();
    };
    this.#wasAway = document.visibilityState !== 'visible';
    document.addEventListener('visibilitychange', look, { signal });
    // From the back/forward cache.
    addEventListener('pageshow', ({ persisted }) => persisted && look(), {
      signal,
    });
  }

  /** Unless it is busy: then its answer says as much, and the question would only wait. */
  #ask(): void {
    if (this.#open.size === 0) this.#db?.ping().catch(() => undefined);
  }

  #tick(): void {
    const [isQuestion] = this.#open.values();
    if (!isQuestion || document.visibilityState !== 'visible') return;
    if (++this.#silence < SILENCE_LIMIT) return;
    this.#stop();
    this.#fail(
      workerFailed(`it has not answered for ${SILENCE_LIMIT} seconds.`),
    );
  }

  #stop(): void {
    clearInterval(this.#timer);
    this.#timer = undefined;
  }
}

function isQuick({ type, data }: WorkerRequest): boolean {
  if (type === 'PING') return true;
  return type === 'RUN_QUERY' && (data as [number, string])[1] === SIGN_OF_LIFE;
}
