/** What tabs need of the browser that they are in. */
export interface TabBrowser {
  readonly locks: Pick<LockManager, 'request'>;
  readonly channel: (name: string) => BroadcastChannel;
  /** Says when the page goes into the back/forward cache, and when it comes back. */
  readonly page: EventTarget;
}

/** What a tab has for as long as it takes part in a shared database. */
export interface TabContext {
  readonly id: string;
  /** The name of the database's file. */
  readonly file: string;
  /** Starts the names of its locks and channels. */
  readonly name: string;
  /** Of what the tabs say to each other. */
  readonly version: string;
  readonly browser: TabBrowser;
  /** Aborts when it takes part no more, with the reason. */
  readonly left: AbortSignal;
}

/** What DuckDB-WASM sends to its worker. */
export interface WorkerRequest {
  readonly messageId: number;
  readonly type: string;
  readonly data?: unknown;
}

/** What the worker answers. */
export interface WorkerResponse {
  readonly requestId: number;
  readonly type: string;
  readonly data?: unknown;
}

/** What a tab says to all the others. */
export type LobbyMessage =
  /** It looks for the host, which is the tab that runs DuckDB, or asks if that is still there. */
  | { readonly type: 'hello'; readonly from: string; readonly version: string }
  /** It is the host from now on. */
  | { readonly type: 'host'; readonly from: string };

/** What the host says to one of the others, its guests. */
export type HostMessage =
  /** DuckDB is still starting, or it is ready. */
  | { readonly type: 'wait' | 'welcome'; readonly from: string }
  /** The two have different versions. */
  | { readonly type: 'refuse' }
  /** The worker has failed. */
  | { readonly type: 'failed'; readonly message: string }
  | { readonly type: 'answer'; readonly response: WorkerResponse };

/** A tab as the host knows it. */
export interface Guest {
  readonly channel: BroadcastChannel;
  /** What it has open in the worker, to close when it is gone. */
  readonly connections: Set<number>;
  readonly files: Set<string>;
  isGone: boolean;
}

/** Which tables a write changes. A tab says it before the write, and again after it. */
export interface ChangeMessage {
  readonly from: string;
  readonly write: number;
  /** Not there when nobody knows which. */
  readonly tables?: readonly string[] | undefined;
  /** Whether they have changed. Not there before the write. */
  readonly changed?: boolean | undefined;
}

/** Hears which tables other tabs have changed. Without them, it may be any. */
export type ChangeListener = (tables?: readonly string[]) => void;
