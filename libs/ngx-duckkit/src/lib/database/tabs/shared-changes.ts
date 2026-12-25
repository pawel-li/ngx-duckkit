import { untilAborted } from '../../core/tasks/tasks';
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
  #ready: Promise<void> = Promise.resolve();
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

  /** Says that a write is about to change tables, or any when it does not name them. What it gives says whether it has. */
  begin(tables?: readonly string[]): (changed: boolean) => void {
    const message = { from: this.#id, write: ++this.#count, tables };
    const shown = this.#shown.signal;
    const channel = this.#channel;
    let settled = false;
    void this.#ready.then(() => {
      if (!settled && !shown.aborted) channel?.postMessage(message);
    });
    return (changed) => {
      if (settled) return;
      settled = true;
      if (!shown.aborted) channel?.postMessage({ ...message, changed });
    };
  }

  close(): void {
    this.#closed.abort();
    this.#hide();
  }

  #open(): void {
    this.#shown = new AbortController();
    const { signal } = this.#shown;
    this.#channel = this.#browser.channel(this.#name);
    this.#channel.onmessage = ({ data }) => this.#hear(data);
    // Others see by it that this tab is there. Wait for it before sending begin().
    this.#ready = new Promise<void>((resolve) => {
      this.#browser.locks
        .request(`${this.#name}:${this.#id}`, { signal }, () => {
          resolve();
          return untilAborted(signal);
        })
        .catch(() => resolve());
    });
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
