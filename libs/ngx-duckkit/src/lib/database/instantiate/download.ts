import type { InstantiationProgress } from '@duckdb/duckdb-wasm';
import { DUCKKIT_ERROR_CODE } from '../../core/errors/constants';
import { messageOf } from '../../core/errors/errors';
import { DuckDBStartError } from '../errors/errors';
import { checkAnswer } from '../files/files';
import { ASK_AFTER, GIVE_UP_AFTER, TRY_AFTER } from './constants';
import { DownloadListener } from './types';

/**
 * Notices that DuckDB's `.wasm` file does not reach the worker. DuckDB-WASM does not say so: the
 * error ends in the worker as a rejection that nothing handles, and no browser tells the page.
 *
 * The page hears only how much has arrived, and hearing nothing proves nothing: the worker is
 * silent while it compiles the file, and also while its parts come fast, one after another. So
 * after a while the page does itself what the worker did. What fails here has failed there too.
 */
export class DownloadWatch {
  readonly #url: string;
  readonly #failed = new AbortController();
  /** Counts seconds in which the page runs, so that one that was asleep does not give up at once. */
  readonly #timer = setInterval(() => this.#tick(), 1000);
  #quiet = 0;
  #patience = GIVE_UP_AFTER;
  /** What has arrived, of how much. The latter is 0 when the server does not say. */
  #loaded = 0;
  #total = 0;
  /** Ends what the page asks for, once the worker says something. */
  #asking = new AbortController();

  constructor(url: string) {
    this.#url = url;
  }

  /** Aborts when the worker cannot get the file, with a {@link DuckDBStartError} that says why. */
  get failed(): AbortSignal {
    return this.#failed.signal;
  }

  /** Hears from the worker that more has arrived. */
  moved({ bytesLoaded, bytesTotal }: InstantiationProgress): void {
    this.#loaded = bytesLoaded;
    this.#total = bytesTotal;
    this.#quiet = 0;
    this.#patience = GIVE_UP_AFTER;
    this.#asking.abort();
    this.#asking = new AbortController();
  }

  /** Stops watching, as DuckDB has started or failed. */
  end(): void {
    clearInterval(this.#timer);
    this.#asking.abort();
  }

  #tick(): void {
    this.#quiet++;
    if (this.#quiet === ASK_AFTER) {
      // Once all has arrived, the server has nothing to add.
      if (this.#total === 0 || this.#loaded !== this.#total)
        this.#check((signal) => this.#ask(signal));
    } else if (this.#quiet === TRY_AFTER) {
      // The total is that of the compressed file, so there may be more, but never less.
      if (this.#loaded < this.#total)
        this.#fail(
          `the download stopped after ${this.#loaded} of ${this.#total} bytes.`,
        );
      else this.#check((signal) => this.#try(signal));
    } else if (this.#quiet === this.#patience) {
      this.#fail(
        'the worker does not say why, but the console of the browser may.',
      );
    }
  }

  /** Fails with what `check` throws, unless the worker says something before that. */
  #check(check: (signal: AbortSignal) => Promise<void>): void {
    const { signal } = this.#asking;
    check(signal).catch((cause: unknown) => {
      if (!signal.aborted) this.#fail(messageOf(cause), cause);
    });
  }

  /** Asks the server for the file, and leaves it there: the worker may still be loading it. */
  async #ask(signal: AbortSignal): Promise<void> {
    const response = await fetch(this.#url, { signal }).catch((error) => {
      // The page's Content Security Policy may forbid what that of the worker allows.
      if (navigator.onLine) return undefined;
      throw error;
    });
    if (!response) return;
    response.body?.cancel().catch(() => undefined);
    checkAnswer(response);
    const type = response.headers.get('content-type');
    if (type?.trim().toLowerCase() !== 'application/wasm')
      throw new Error(
        `the server sends it as "${type}", and browsers take only "application/wasm".`,
      );
  }

  /** Loads and compiles the file, as the worker does. The browser's cache may have it by now. */
  async #try(signal: AbortSignal): Promise<void> {
    const response = await fetch(this.#url, { signal });
    checkAnswer(response);
    await WebAssembly.compileStreaming(response);
    // This device can do it, and the worker had begun long before. It gets as long again.
    this.#patience = this.#quiet + TRY_AFTER;
  }

  #fail(reason: string, cause?: unknown): void {
    this.end();
    this.#failed.abort(
      new DuckDBStartError(
        DUCKKIT_ERROR_CODE.START_FAILED,
        `[ngx-duckkit] DuckDB did not load from ${this.#url}: ${reason}`,
        { cause },
      ),
    );
  }
}

/**
 * Tells how far the download of DuckDB's `.wasm` file is, for people to see.
 *
 * The worker counts the bytes after unpacking, but its total is the length that the server gives. When
 * the server compresses the file, that is the length of the compressed one, which the count passes
 * after a quarter of the way. The worker does not say which it is, so the page asks the server for
 * the headers of the file, once somebody looks. Until they say that it is not compressed, there is
 * no total.
 */
export class DownloadReport {
  readonly #url: string;
  readonly #tell: DownloadListener;
  readonly #ended = new AbortController();
  #asked = false;
  #total: number | undefined;

  constructor(url: string, tell: DownloadListener) {
    this.#url = url;
    this.#tell = tell;
  }

  /** Hears from the worker that more has arrived. */
  moved({ bytesLoaded: loaded, bytesTotal }: InstantiationProgress): void {
    // The worker may still have something to say after the start has failed.
    if (this.#ended.signal.aborted) return;
    // Then the server compresses the file, and does not say so.
    if (this.#total !== undefined && loaded > this.#total)
      this.#total = undefined;
    const wanted = this.#tell({ loaded, total: this.#total });
    if (wanted && bytesTotal > 0 && !this.#asked) {
      this.#asked = true;
      void this.#ask(bytesTotal);
    }
  }

  /** The file has arrived, or will not. */
  end(): void {
    this.#ended.abort();
    this.#tell(undefined);
  }

  /** Takes `length` for the total, if the server says that it does not compress the file. */
  async #ask(length: number): Promise<void> {
    try {
      // That of Angular makes a GET of every request, so it would get the whole file again.
      if (navigator.serviceWorker?.controller) return;
      const response = await fetch(this.#url, {
        method: 'HEAD',
        // Chrome's cache would hold the answer back until the worker has the whole file.
        cache: 'no-store',
        signal: this.#ended.signal,
      });
      if (isWhole(response, length)) this.#total = length;
    } catch {
      // Then there is no total. A frame in a sandbox may not even ask for the service worker.
    }
  }
}

/** Whether an answer says that a file comes without compression, and has this length. */
function isWhole({ headers, type }: Response, length: number): boolean {
  // Of another origin, the page sees only the headers that it allows, and not that there are more.
  const allowed = headers.get('access-control-expose-headers') ?? '';
  return (
    (type === 'basic' || allowed.includes('*')) &&
    !headers.has('content-encoding') &&
    // Some servers do not say that they compress the file when asked for its headers alone.
    Number(headers.get('content-length')) === length
  );
}
