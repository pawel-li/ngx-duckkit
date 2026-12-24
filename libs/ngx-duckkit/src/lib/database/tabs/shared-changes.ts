import { ChangeListener, ChangeMessage, TabBrowser } from './types';

/** Tells the other tabs which tables this one changes, and hears it from them. */
export class SharedChanges {
  readonly #browser: TabBrowser;
  readonly #name: string;
  readonly #listener: ChangeListener;
  readonly #id = Math.random().toString(36).slice(2);
  /** The writes under way in other tabs, each with what ends the wait for its tab to close. */
  readonly #writes = new Map<string, AbortController>();
  #count = 0;
  #channel: BroadcastChannel | undefined;
  /** Aborts when the page goes away, for good or into the back/forward cache. */
  #shown = new AbortController();
  readonly #closed = new AbortController();

  constructor(name: string, browser: TabBrowser, listener: ChangeListener) {
    this.#name = `${name}:changes`;
    this.#browser = browser;
    this.#listener = listener;
    this.#open();
    const { signal } = this.#closed;
    browser.page.addEventListener('pagehide', () => this.#hide(), { signal });
    browser.page.addEventListener(
      'pageshow',
      () => {
        if (!this.#shown.signal.aborted) return;
        this.#open();
        // It has heard nothing meanwhile.
        this.#listener();
      },
      { signal },
    );
  }

  /** Says that a write is about to change tables. What it gives says whether it has. */
  begin(tables: readonly string[]): (changed: boolean) => void {
    const message = { from: this.#id, write: ++this.#count, tables };
    this.#tell(message);
    return (changed) => this.#tell({ ...message, changed });
  }

  close(): void {
    this.#closed.abort();
    this.#hide();
  }

  #tell(message: ChangeMessage): void {
    // After it has closed, the others learn it from the lock.
    if (!this.#shown.signal.aborted) this.#channel?.postMessage(message);
  }

  #open(): void {
    this.#shown = new AbortController();
    const { signal } = this.#shown;
    this.#channel = this.#browser.channel(this.#name);
    this.#channel.onmessage = ({ data }) => this.#hear(data);
    // Others see by it that this tab is there.
    this.#browser.locks
      .request(
        `${this.#name}:${this.#id}`,
        { signal },
        () =>
          new Promise<void>((resolve) =>
            signal.addEventListener('abort', () => resolve()),
          ),
      )
      .catch(() => undefined);
  }

  #hide(): void {
    this.#shown.abort();
    this.#channel?.close();
    for (const waiting of this.#writes.values()) waiting.abort();
    this.#writes.clear();
  }

  #hear({ from, write, tables, changed }: ChangeMessage): void {
    const key = `${from}:${write}`;
    this.#writes.get(key)?.abort();
    this.#writes.delete(key);
    if (changed) this.#listener(tables);
    if (changed !== undefined) return;

    // A tab may close before it says how its write went. Then it may be done.
    const waiting = new AbortController();
    this.#writes.set(key, waiting);
    this.#browser.locks
      .request(
        `${this.#name}:${from}`,
        { mode: 'shared', signal: waiting.signal },
        () => {
          if (this.#writes.delete(key)) this.#listener(tables);
        },
      )
      .catch(() => undefined);
  }
}
