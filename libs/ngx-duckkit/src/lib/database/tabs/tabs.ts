import { DUCKKIT_ERROR_CODE } from '../../core/errors/constants';
import { DuckkitError } from '../../core/errors/errors';
import {
  abortable,
  throwIfAborted,
  untilAborted,
} from '../../core/tasks/tasks';
import { AbortSignals } from '../../core/tasks/types';
import { DuckDBStartError } from '../errors/errors';
import { NAME_PREFIX, PROTOCOL } from './constants';
import { GuestWorker } from './guest';
import { TabHost } from './host';
import { SharedChanges } from './shared-changes';
import { ChangeListener, LobbyMessage, TabBrowser, TabContext } from './types';

/**
 * Has the tabs of an app share a database. Only one tab can have its file open: the host, which
 * runs DuckDB. The others are its guests, whose requests go to its worker. When the host closes,
 * the next tab that needs DuckDB becomes the host.
 */
export class DatabaseTabs {
  readonly #file: string;
  readonly #name: string;
  readonly #given: TabBrowser | undefined;
  /** While the page is in the back/forward cache, where it must not keep others waiting. */
  #away: Promise<unknown> | undefined;

  constructor(file: string, browser?: TabBrowser) {
    this.#file = file;
    this.#name = `${NAME_PREFIX}${file}`;
    this.#given = browser;
  }

  /** Takes part, as the host if there is none. `version` is that of DuckDB-WASM. */
  async join(version: string): Promise<DatabaseTab> {
    try {
      return await this.#join(version);
    } catch (error) {
      // The browser has the APIs, and refuses them to a page that may not keep data.
      throw (error as Error | undefined)?.name === 'SecurityError'
        ? unsupported(error)
        : error;
    }
  }

  async #join(version: string): Promise<DatabaseTab> {
    const browser = this.#browser();
    await this.#away;
    const tab = new DatabaseTab(
      this.#file,
      this.#name,
      `${PROTOCOL}/${version}`,
      browser,
    );
    browser.page.addEventListener(
      'pagehide',
      () => {
        this.#away = new Promise((resolve) =>
          browser.page.addEventListener('pageshow', resolve, { once: true }),
        );
        tab.leave();
      },
      { signal: tab.left },
    );
    await tab.join();
    return tab;
  }

  /** Runs `task` while no other tab runs one of this name. */
  alone<T>(
    name: string,
    task: () => Promise<T>,
    signals: AbortSignals,
  ): Promise<T> {
    const run = async () => {
      throwIfAborted(signals);
      // Not until the task ends, as it may wait for a worker that is gone.
      return abortable(task(), signals);
    };
    const { locks } = this.#browser();
    return abortable(locks.request(`${this.#name}:${name}`, run), signals);
  }

  /** Has `listener` hear which tables other tabs change. */
  changes(listener: ChangeListener): SharedChanges {
    return new SharedChanges(this.#name, this.#browser(), listener);
  }

  #browser(): TabBrowser {
    if (this.#given) return this.#given;
    if (!navigator.locks || typeof BroadcastChannel === 'undefined') {
      throw unsupported();
    }
    return {
      locks: navigator.locks,
      channel: (name) => new BroadcastChannel(name),
      page: window,
    };
  }
}

/** One start of DuckDB in a tab that shares its database: here, or in another tab. */
export class DatabaseTab {
  /** Aborts `left`. Who finds out that DuckDB is broken aborts it with that, and the other tabs hear of it. */
  readonly leaving = new AbortController();
  readonly #tab: TabContext;
  readonly #lobby: BroadcastChannel;
  #host: TabHost | undefined;
  #guest: GuestWorker | undefined;

  constructor(
    file: string,
    name: string,
    version: string,
    browser: TabBrowser,
  ) {
    const id = Math.random().toString(36).slice(2);
    this.#tab = { id, file, name, version, browser, left: this.left };
    this.#lobby = browser.channel(name);
    this.left.addEventListener('abort', () => this.#lobby.close());
  }

  /**
   * Aborts when DuckDB is out of reach: the tab that runs it has closed, its worker has failed,
   * or this tab has left.
   */
  get left(): AbortSignal {
    return this.leaving.signal;
  }

  /** Stands in for DuckDB's worker when another tab runs it. */
  get worker(): Worker | undefined {
    return this.#guest as unknown as Worker | undefined;
  }

  async join(): Promise<void> {
    const { id, name } = this.#tab;
    try {
      // The host waits for this lock, to learn that this tab is gone.
      await this.#hold(`${name}:${id}`);
      const guest = new GuestWorker(this.#tab, this.#lobby, (reason) =>
        this.leave(reason),
      );
      this.#lobby.onmessage = ({ data }: MessageEvent<LobbyMessage>) => {
        if (data.type === 'hello') this.#host?.greet(data.from, data.version);
        else if (!this.#host) guest.meet(data.from);
      };
      // The host has this one. The others wait for it in line.
      const turn = this.#hold(name);
      const isHost = await Promise.race([
        turn.then(() => true),
        guest.enter().then(() => false),
      ]);
      if (isHost) {
        guest.end();
        this.#host = new TabHost(this.#tab, (reason) => this.leave(reason));
        this.#lobby.postMessage({
          type: 'host',
          from: id,
        } satisfies LobbyMessage);
      } else {
        this.#guest = guest;
        // The host that let it in is gone, and the next one is a tab that starts from here.
        turn.then(
          () => {
            if (this.left.aborted) return;
            const hostId = guest.hostId;
            if (!hostId) return this.leave();
            this.#tab.browser.locks
              .request(
                `${name}:failed:${hostId}`,
                { mode: 'shared', signal: this.left },
                () => this.leave(),
              )
              .catch(() => undefined);
          },
          () => undefined,
        );
      }
    } catch (error) {
      const { aborted, reason } = this.left;
      this.leave();
      throw aborted ? reason : error;
    }
  }

  /** Takes the worker that the host has started. Before anything else listens to it. */
  attach(worker: Worker): void {
    const terminate = worker.terminate.bind(worker);
    // Before the lock is free, as the next host needs the file.
    this.left.addEventListener('abort', terminate);
    worker.terminate = () => this.leave();
    this.#host?.attach(worker);
  }

  /** Lets the guests in, once the host has the database open. */
  open(): void {
    this.#host?.open();
  }

  /** Takes part no more, by default as the host has closed. */
  leave(
    reason: Error = new DuckkitError(
      DUCKKIT_ERROR_CODE.TAB_CLOSED,
      `[ngx-duckkit] The tab that ran the database "${this.#tab.file}" closed before it answered. A write may be done, or not.`,
    ),
  ): void {
    this.leaving.abort(reason);
  }

  /** Waits for a lock, and keeps it until this tab leaves. */
  #hold(name: string): Promise<void> {
    const { browser, left } = this.#tab;
    return new Promise((resolve, reject) => {
      const keep = () => {
        resolve();
        return untilAborted(left).then(() => this.#host?.readyToRelease());
      };
      browser.locks.request(name, { signal: left }, keep).catch(reject);
    });
  }
}

function unsupported(cause?: unknown): DuckDBStartError {
  return new DuckDBStartError(
    DUCKKIT_ERROR_CODE.STORAGE_UNSUPPORTED,
    '[ngx-duckkit] This browser gives the page no Web Locks or BroadcastChannel, which tabs need to share a database. It needs HTTPS or localhost, and may be off when site data is blocked.',
    { cause },
  );
}
