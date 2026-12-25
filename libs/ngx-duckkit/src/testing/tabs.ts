import type { TabBrowser } from '../lib/database/tabs/types';

/** A tab of a {@link fakeBrowser}. */
export interface FakeTab extends TabBrowser {
  readonly page: EventTarget;
  /**
   * Is gone from one moment to the next, as when its process dies: its locks are free and its
   * channels silent, without any code of its own.
   */
  crash(): void;
  /** Stops for as long as it is `true`, as a tab that the system has put to sleep. It keeps its locks. */
  asleep: boolean;
}

interface LockRequest {
  readonly tab: FakeTab;
  readonly mode: LockMode;
  readonly run: (done: () => void) => void;
}

/**
 * Web Locks and channels as the tabs of one browser have them, for specs in which all tabs are in
 * one thread. Channels deliver in tasks, as real ones do, so what a message has set off in promises
 * is done before the next one.
 */
export function fakeBrowser() {
  const held = new Map<string, LockRequest[]>();
  const queued = new Map<string, LockRequest[]>();
  const channels = new Set<{
    readonly name: string;
    readonly tab: FakeTab;
    onmessage: ((event: { data: unknown }) => void) | null;
  }>();
  const crashed = new Set<FakeTab>();

  const listOf = (map: Map<string, LockRequest[]>, name: string) => {
    const list = map.get(name) ?? [];
    map.set(name, list);
    return list;
  };
  const remove = (list: LockRequest[], request: LockRequest) => {
    const at = list.indexOf(request);
    if (at >= 0) list.splice(at, 1);
    return at >= 0;
  };
  /** Grants a lock to those that are next in line for it. */
  const grant = (name: string) => {
    const waiting = listOf(queued, name);
    const holding = listOf(held, name);
    for (;;) {
      const [next] = waiting;
      const shared = [next, ...holding].every((it) => it?.mode === 'shared');
      if (!next || (holding.length > 0 && !shared)) return;
      waiting.shift();
      holding.push(next);
      setImmediate(() => {
        if (!crashed.has(next.tab))
          next.run(() => {
            if (remove(holding, next)) grant(name);
          });
      });
    }
  };

  const openTab = (): FakeTab => {
    const request = (
      name: string,
      options: LockOptions | LockGrantedCallback<unknown>,
      callback?: LockGrantedCallback<unknown>,
    ): Promise<unknown> => {
      const { mode = 'exclusive', signal } =
        typeof options === 'function' ? {} : options;
      const task = (callback ?? options) as LockGrantedCallback<unknown>;
      return new Promise((resolve, reject) => {
        if (crashed.has(tab)) return;
        if (signal?.aborted) return reject(signal.reason);
        const request: LockRequest = {
          tab,
          mode,
          run: (done) =>
            void Promise.resolve()
              .then(() => {
                signal?.throwIfAborted();
                return task({ name, mode });
              })
              .finally(done)
              .then(resolve, reject),
        };
        signal?.addEventListener('abort', () => {
          if (!remove(listOf(queued, name), request)) return;
          reject(signal.reason);
          grant(name);
        });
        listOf(queued, name).push(request);
        grant(name);
      });
    };
    const tab: FakeTab = {
      locks: { request: request as LockManager['request'] },
      page: new EventTarget(),
      asleep: false,
      channel: (name) => {
        const channel = {
          name,
          tab,
          onmessage: null,
          postMessage: (message: unknown) => {
            const data = structuredClone(message);
            if (crashed.has(tab)) return;
            if (!channels.has(channel))
              throw new DOMException('Closed', 'InvalidStateError');
            for (const other of channels) {
              if (other === channel || other.name !== name) continue;
              const deliver = () => {
                if (!channels.has(other)) return;
                if (other.tab.asleep) setImmediate(deliver);
                else other.onmessage?.({ data: structuredClone(data) });
              };
              setImmediate(deliver);
            }
          },
          close: () => void channels.delete(channel),
        };
        channels.add(channel);
        return channel as unknown as BroadcastChannel;
      },
      crash: () => {
        crashed.add(tab);
        for (const channel of channels)
          if (channel.tab === tab) channels.delete(channel);
        for (const list of [...queued.values(), ...held.values()]) {
          const others = list.filter((request) => request.tab !== tab);
          list.splice(0, list.length, ...others);
        }
        for (const name of queued.keys()) grant(name);
      },
    };
    return tab;
  };

  const namesOf = (map: Map<string, LockRequest[]>, tab: FakeTab) =>
    [...map].flatMap(([name, list]) =>
      list.some((request) => request.tab === tab) ? [name] : [],
    );

  return {
    openTab,
    /** The names of the locks that a tab has. */
    locksOf: (tab: FakeTab) => namesOf(held, tab),
    /** The names of the locks that it is in line for. */
    waitsOf: (tab: FakeTab) => namesOf(queued, tab),
  };
}
