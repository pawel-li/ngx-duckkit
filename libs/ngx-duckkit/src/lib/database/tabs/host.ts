import { DUCKKIT_ERROR_CODE } from '../../core/errors/constants';
import { DuckkitError } from '../../core/errors/errors';
import { untilAborted } from '../../core/tasks/tasks';
import { workerFailed } from '../errors/errors';
import { FAILED } from './constants';
import {
  Guest,
  HostMessage,
  TabContext,
  WorkerRequest,
  WorkerResponse,
} from './types';

/** Has other tabs, the guests, use the DuckDB that this one runs. */
export class TabHost {
  readonly #tab: TabContext;
  /** Has the tab take part no more. */
  readonly #leave: (reason: Error) => void;
  readonly #guests = new Map<string, Guest>();
  /** What to do with the answers to requests that DuckDB-WASM in this tab did not make. They count down from -1. */
  readonly #answers = new Map<number, (response: WorkerResponse) => void>();
  /** Aborts when this tab need not know any more which guests are there. */
  readonly #watch = new AbortController();
  /** Aborts once every guest has left after the worker failed. */
  #failDone: AbortController | undefined;
  #releasing: Promise<void> | undefined;
  #requests = 0;
  #worker: Worker | undefined;
  #isOpen = false;

  constructor(tab: TabContext, leave: (reason: Error) => void) {
    this.#tab = tab;
    this.#leave = leave;
    tab.left.addEventListener('abort', () => {
      // Some may still come from the worker.
      this.#answers.clear();
      const { code, message }: DuckkitError = tab.left.reason;
      // Those that still wait start one of their own, which may do better.
      if (
        this.#isOpen &&
        this.#guests.size > 0 &&
        code === DUCKKIT_ERROR_CODE.WORKER_FAILED
      )
        this.#tellFailed(message);
      else this.#end();
    });
  }

  /** Resolves once the host lock may be released without racing ahead of a `failed` broadcast. */
  readyToRelease(): Promise<void> {
    return this.#releasing ?? Promise.resolve();
  }

  /** Takes the worker, before DuckDB-WASM listens to it, which would warn of answers for others. */
  attach(worker: Worker): void {
    this.#worker = worker;
    worker.addEventListener('message', (event: MessageEvent) => {
      const response: WorkerResponse = event.data;
      const { requestId } = response;
      // DuckDB-WASM counts from 0 up.
      if (requestId >= 0) return;
      event.stopImmediatePropagation();
      const answer = this.#answers.get(requestId);
      this.#answers.delete(requestId);
      answer?.(response);
    });
  }

  /**
   * Tells the guests that the worker failed. The next host waits until they have heard it, or they
   * would take this tab for one that has closed.
   */
  #tellFailed(message: string): void {
    const { browser, name, id } = this.#tab;
    const done = (this.#failDone = new AbortController());
    const { signal } = done;
    browser.page.addEventListener('pagehide', () => done.abort(), {
      once: true,
      signal,
    });
    signal.addEventListener('abort', () => this.#end());
    this.#releasing = new Promise<void>((resolve) => {
      browser.locks
        .request(`${name}:failed:${id}`, { signal }, () => {
          resolve();
          return untilAborted(signal);
        })
        .catch(() => resolve());
    });
    this.#tellAll({ type: FAILED, message });
  }

  /** Listens to the guests no more. */
  #end(): void {
    this.#watch.abort();
    for (const { channel } of this.#guests.values()) channel.close();
  }

  /** Lets the guests in, once the database is open. */
  open(): void {
    this.#isOpen = true;
    this.#tellAll(this.#state());
  }

  /** Answers a tab that says hello. */
  greet(from: string, version: string): void {
    const { browser, name } = this.#tab;
    let guest = this.#guests.get(from);
    if (!guest) {
      const channel = browser.channel(`${name}:${from}`);
      if (version !== this.#tab.version) {
        channel.postMessage({ type: 'refuse' } satisfies HostMessage);
        channel.close();
        return;
      }
      const added = (guest = {
        channel,
        connections: new Set(),
        files: new Set(),
        isGone: false,
      });
      channel.onmessage = ({ data }) => this.#relay(added, data);
      this.#guests.set(from, guest);
      // It has this lock for as long as it is there.
      browser.locks
        .request(`${name}:${from}`, { signal: this.#watch.signal }, () =>
          this.#forget(from),
        )
        .catch(() => undefined);
    }
    guest.channel.postMessage(this.#state());
  }

  #state(): HostMessage {
    return { type: this.#isOpen ? 'welcome' : 'wait', from: this.#tab.id };
  }

  #tellAll(message: HostMessage): void {
    for (const { channel } of this.#guests.values())
      channel.postMessage(message);
  }

  /** Passes a guest's request on to the worker, and the answer back. */
  #relay(guest: Guest, { messageId, type, data }: WorkerRequest): void {
    const { channel, connections, files } = guest;
    const answer = ({ type, data }: Omit<WorkerResponse, 'requestId'>) =>
      channel.postMessage({
        type: 'answer',
        response: { requestId: messageId, type, data },
      } satisfies HostMessage);

    if (type === FAILED)
      return this.#leave(
        new DuckkitError(DUCKKIT_ERROR_CODE.WORKER_FAILED, data as string),
      );
    if (type.startsWith('REGISTER_')) files.add((data as [string])[0]);
    else if (type === 'DROP_FILE') files.delete(data as string);
    else if (type === 'DROP_FILES') {
      const names = data as readonly string[] | undefined;
      // Without a name, DuckDB drops all files, those of other tabs too.
      const own = names?.length ? names : [...files];
      if (own.length === 0) return answer({ type: 'OK', data: null });
      for (const name of own) files.delete(name);
      data = own;
    } else if (type === 'DISCONNECT') {
      // Twice, it would free memory that another connection may have by now.
      if (!connections.delete(data as number))
        return answer({ type: 'OK', data: null });
    }
    this.#ask(type, data, (response) => {
      if (response.type === 'CONNECTION_INFO')
        connections.add(response.data as number);
      // It always works, unless DuckDB is broken. That tab has not started, so it cannot ask.
      else if (type === 'CONNECT' && response.type === 'ERROR')
        return this.#leave(workerFailed((response.data as Error).message));
      if (guest.isGone) this.#cleanUp(guest);
      else answer(response);
    });
  }

  #forget(from: string): void {
    const guest = this.#guests.get(from);
    if (!guest) return;
    this.#guests.delete(from);
    guest.isGone = true;
    guest.channel.close();
    this.#cleanUp(guest);
    if (this.#failDone && this.#guests.size === 0) this.#failDone.abort();
  }

  /** Closes what a guest has left open. A transaction of its own is rolled back. */
  #cleanUp({ connections, files }: Guest): void {
    for (const connection of connections) this.#ask('DISCONNECT', connection);
    for (const file of files) this.#ask('DROP_FILE', file);
    connections.clear();
    files.clear();
  }

  #ask(
    type: string,
    data: unknown,
    answer: (response: WorkerResponse) => void = () => undefined,
  ): void {
    const messageId = --this.#requests;
    this.#answers.set(messageId, answer);
    this.#worker?.postMessage({ messageId, type, data });
  }
}
