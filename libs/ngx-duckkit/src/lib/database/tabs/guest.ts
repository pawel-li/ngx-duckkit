import { DUCKKIT_ERROR_CODE } from '../../core/errors/constants';
import { DuckkitError } from '../../core/errors/errors';
import { DuckDBStartError } from '../errors/errors';
import { FAILED, HELLO_INTERVAL, HOST_ONLY, MAX_SILENCE } from './constants';
import {
  HostMessage,
  LobbyMessage,
  TabContext,
  WorkerRequest,
  WorkerResponse,
} from './types';

/** Stands in for DuckDB's worker in a tab that has another one, the host, run it. */
export class GuestWorker extends EventTarget {
  readonly #tab: TabContext;
  readonly #lobby: BroadcastChannel;
  readonly #channel: BroadcastChannel;
  /** Has the tab take part no more. Without a reason, as the host is gone. */
  readonly #leave: (reason?: Error) => void;
  /** The tab that has let this one in. */
  #host: string | undefined;
  #settle: { enter: () => void; fail: (reason: Error) => void } | undefined;
  /** The requests without an answer. */
  readonly #waiting = new Set<number>();
  /** How often in a row it has said hello and heard nothing. */
  #silence = 0;
  #timer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    tab: TabContext,
    lobby: BroadcastChannel,
    leave: (reason?: Error) => void,
  ) {
    super();
    this.#tab = tab;
    this.#lobby = lobby;
    this.#leave = leave;
    this.#channel = tab.browser.channel(`${tab.name}:${tab.id}`);
    this.#channel.onmessage = ({ data }) => this.#hear(data);
    tab.left.addEventListener('abort', () => this.end());
  }

  /** Looks for the host. Resolves once that lets this tab in. */
  enter(): Promise<void> {
    return new Promise((enter, fail) => {
      this.#settle = { enter, fail };
      this.#sayHello();
      this.#watch();
    });
  }

  /** The host that let this guest in, if any. */
  get hostId(): string | undefined {
    return this.#host;
  }

  /** Hears that a tab is the host now. */
  meet(host: string): void {
    if (this.#isOther(host)) this.#leave();
    else if (this.#host === undefined) {
      // A newly elected host gets the full timeout window to respond.
      this.#silence = 0;
      this.#sayHello();
    }
  }

  postMessage({ messageId, type, data }: WorkerRequest): void {
    const { left } = this.#tab;
    if (left.aborted) return this.#refuse(messageId, left.reason);
    if (HOST_ONLY.has(type)) {
      const message = `[ngx-duckkit] Tabs share this database, which only ngx-duckkit may open or reset.`;
      return this.#refuse(messageId, new Error(message));
    }
    // A copy: a channel moves nothing, so the caller keeps its data.
    this.#channel.postMessage({ messageId, type, data });
    this.#waiting.add(messageId);
    this.#watch();
  }

  terminate(): void {
    this.#leave();
  }

  /** Listens no more, and answers what still waits with why. */
  end(): void {
    clearTimeout(this.#timer);
    const reason: DuckkitError | undefined = this.#tab.left.reason;
    // The host has to replace the worker. It may have said so itself, and then it is gone.
    if (
      this.#host !== undefined &&
      reason?.code === DUCKKIT_ERROR_CODE.WORKER_FAILED
    )
      this.#channel.postMessage({
        messageId: -1,
        type: FAILED,
        data: reason.message,
      } satisfies WorkerRequest);
    this.#channel.close();
    for (const id of this.#waiting) this.#refuse(id, this.#tab.left.reason);
  }

  #hear(message: HostMessage): void {
    this.#silence = 0;
    switch (message.type) {
      case 'answer':
        return this.#answer(message.response);
      case 'refuse':
        return this.#fail(
          `is open in another tab, with another version of this app. Reload or close that tab and try again.`,
        );
      case 'failed':
        return this.#leave(
          new DuckkitError(DUCKKIT_ERROR_CODE.WORKER_FAILED, message.message),
        );
      case 'welcome':
      case 'wait':
        if (this.#isOther(message.from)) return this.#leave();
        if (message.type === 'wait') return;
        this.#host = message.from;
        this.#settle?.enter();
    }
  }

  #isOther(host: string): boolean {
    return this.#host !== undefined && this.#host !== host;
  }

  #sayHello(): void {
    this.#silence++;
    const { id, version } = this.#tab;
    this.#lobby.postMessage({
      type: 'hello',
      from: id,
      version,
    } satisfies LobbyMessage);
  }

  /** Asks every few seconds whether the host is there, for as long as this tab waits for it. */
  #watch(): void {
    this.#timer ??= setTimeout(() => {
      this.#timer = undefined;
      if (this.#host !== undefined && this.#waiting.size === 0) return;
      if (this.#silence < MAX_SILENCE) {
        this.#sayHello();
        this.#watch();
      } else if (this.#host === undefined) {
        this.#fail(
          `is open in another tab, which does not answer. Close it there and try again.`,
        );
      } else {
        // The next start says so, unless it is back by then.
        this.#leave();
      }
    }, HELLO_INTERVAL);
  }

  #fail(why: string): void {
    this.#settle?.fail(
      new DuckDBStartError(
        DUCKKIT_ERROR_CODE.STORAGE_IN_USE,
        `[ngx-duckkit] The database "${this.#tab.file}" ${why}`,
      ),
    );
  }

  #answer(response: WorkerResponse): void {
    this.#waiting.delete(response.requestId);
    this.dispatchEvent(new MessageEvent('message', { data: response }));
  }

  #refuse(requestId: number, { name, message }: Error): void {
    this.#answer({ requestId, type: 'ERROR', data: { name, message } });
  }
}
