import { DUCKKIT_ERROR_CODE } from '../../core/errors/constants';
import { DuckkitError } from '../../core/errors/errors';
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
  #requests = 0;
  #worker: Worker | undefined;
  #isOpen = false;

  constructor(tab: TabContext, leave: (reason: Error) => void) {
    this.#tab = tab;
    this.#leave = leave;
    tab.left.addEventListener('abort', () => {
      const { code, message }: DuckkitError = tab.left.reason;
      // Those that still wait start one of their own, which may do better.
      if (this.#isOpen && code === DUCKKIT_ERROR_CODE.WORKER_FAILED)
        this.#tellAll({ type: FAILED, message });
      for (const { channel } of this.#guests.values()) channel.close();
      // Some may still come from the worker.
      this.#answers.clear();
    });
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

  /** Lets the guests in, once the database is open. */
  open(): void {
    this.#isOpen = true;
    this.#tellAll(this.#state());
  }

  /** Answers a tab that says hello. */
  greet(from: string, version: string): void {
    const { browser, name, left } = this.#tab;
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
        .request(`${name}:${from}`, { signal: left }, () => this.#forget(from))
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
