import type { AsyncDuckDB, DuckDBBundles } from '@duckdb/duckdb-wasm';
import { DUCKKIT_ERROR_CODE } from '../../core/errors/constants';
import { sqlString } from '../../core/sql/sql';
import { abortable } from '../../core/tasks/tasks';
import { DuckDBStartError, toStartError, workerFailed } from '../errors/errors';
import { runStatements } from '../statements/statements';
import { WORKER_FAILURES } from './constants';
import { DownloadReport, DownloadWatch } from './download';
import { refuseAfter } from './refuse';
import { SilenceWatch } from './silence';
import { DownloadListener, InstantiateDuckDBOptions } from './types';

/**
 * Starts DuckDB-WASM in a Web Worker and returns the database.
 *
 * `@duckdb/duckdb-wasm` is imported on demand, so neither its JavaScript nor the `.wasm` file
 * (about 36 MB, 8 MB gzipped) is part of the app's initial bundle. `selectBundle()` picks the
 * fastest build the browser supports.
 *
 * Rejects with a {@link DuckDBStartError}: `not-in-browser` on the server, `bad-bundle`, or
 * `start-failed`, with the error of DuckDB-WASM or of the browser as its `cause` if there was one.
 */
export async function instantiateDuckDB(
  options: InstantiateDuckDBOptions = {},
): Promise<AsyncDuckDB> {
  return startDuckDB(options);
}

/**
 * Does what {@link instantiateDuckDB} does, for the service: it also tells how far the download is,
 * and gives it up when `destroyed` aborts.
 */
export async function startDuckDB(
  options: InstantiateDuckDBOptions,
  tell?: DownloadListener,
  destroyed?: AbortSignal,
): Promise<AsyncDuckDB> {
  try {
    return await start(options, tell, destroyed);
  } catch (error) {
    throw toStartError(error);
  }
}

async function start(
  options: InstantiateDuckDBOptions,
  tell: DownloadListener | undefined,
  destroyed: AbortSignal | undefined,
): Promise<AsyncDuckDB> {
  if (typeof Worker === 'undefined' || typeof document === 'undefined') {
    throw new DuckDBStartError(
      DUCKKIT_ERROR_CODE.NOT_IN_BROWSER,
      '[ngx-duckkit] DuckDB-WASM needs a browser with Web Workers. It cannot start on the server (SSR) or in Node.',
    );
  }

  const duckdb = await import('@duckdb/duckdb-wasm');
  const bundle = await duckdb.selectBundle(
    options.bundles ?? duckdb.getJsDelivrBundles(),
  );
  if (!bundle.mainWorker)
    throw new DuckDBStartError(
      DUCKKIT_ERROR_CODE.BAD_BUNDLE,
      '[ngx-duckkit] The selected DuckDB bundle has no worker script.',
    );
  const logger = options.logger ?? new duckdb.VoidLogger();

  destroyed?.throwIfAborted();
  const joining = options.storage?.tabs?.join(duckdb.PACKAGE_VERSION);
  void joining
    ?.then((joined) => {
      if (destroyed?.aborted) joined?.leave();
    })
    .catch(() => undefined);
  const tab = joining ? await abortable(joining, [destroyed]) : undefined;
  if (destroyed?.aborted) {
    tab?.leave();
    throw destroyed.reason;
  }
  if (tab?.worker) {
    // Another tab runs DuckDB, and has the database open.
    const db = new duckdb.AsyncDuckDB(logger, tab.worker);
    WORKER_FAILURES.set(db, tab.leaving);
    return db;
  }

  // Every URL is made absolute, as the worker resolves relative ones against its own URL.
  const absolute = (url: string) => new URL(url, document.baseURI).href;
  const script = absolute(bundle.mainWorker);
  const wasm = absolute(bundle.mainModule);

  // A browser starts a worker only from the page's own origin. Self-hosted files are, so the
  // worker starts from them directly, which a Content Security Policy of 'self' allows. Files
  // from a CDN go through a blob: URL, whose worker may load scripts from any origin.
  const blobUrl =
    new URL(script).origin === location.origin
      ? undefined
      : URL.createObjectURL(
          new Blob([`importScripts(${JSON.stringify(script)});`], {
            type: 'text/javascript',
          }),
        );

  let db: AsyncDuckDB | undefined;
  try {
    const worker = new Worker(blobUrl ?? script);
    const silence = new SilenceWatch(worker);
    const failing = tab?.leaving ?? new AbortController();
    const failure = failing.signal;
    refuseAfter(failure, worker);
    tab?.attach(worker);
    watchErrors(worker, failing);
    db = new duckdb.AsyncDuckDB(logger, worker);
    const watch = new DownloadWatch(wasm);
    const report = tell && new DownloadReport(wasm, tell);
    await abortable(
      db.instantiate(
        wasm,
        bundle.pthreadWorker ? absolute(bundle.pthreadWorker) : null,
        // All that is known of how far the download is comes through here.
        (progress) => {
          watch.moved(progress);
          report?.moved(progress);
        },
      ),
      [failure, watch.failed, destroyed],
    ).finally(() => {
      watch.end();
      report?.end();
    });
    if (options.storage) {
      const opened = options.storage.open(db, options.config ?? {});
      await abortable(opened, [failure, destroyed]);
    } else if (options.config) {
      await abortable(db.open(options.config), [failure, destroyed]);
    }
    if (options.extensions !== undefined) {
      const folder = absolute(options.extensions);
      await abortable(useExtensions(db, folder), [failure, destroyed]);
    }
    destroyed?.throwIfAborted();
    WORKER_FAILURES.set(db, failing);
    silence.start(db, failing);
    tab?.open();
    return db;
  } catch (error) {
    await db?.terminate().catch(() => undefined);
    tab?.leave();
    throw error;
  } finally {
    if (blobUrl) URL.revokeObjectURL(blobUrl);
  }
}

/** Has DuckDB download its extensions from a folder. Before anything runs that needs one. */
function useExtensions(db: AsyncDuckDB, folder: string): Promise<void> {
  // DuckDB adds a slash, and `<version>/<platform>/<name>.duckdb_extension.wasm`.
  const url = sqlString(folder.replace(/\/+$/, ''));
  return runStatements(db, `SET GLOBAL custom_extension_repository = ${url}`);
}

/**
 * Aborts `failing` when `worker` cannot load its script, or fails later, and ends the worker when
 * that aborts for any reason. That of a tab that shares the database also aborts when it takes part
 * no more.
 */
function watchErrors(worker: Worker, failing: AbortController): void {
  // DuckDB-WASM has dropped its requests, so it is of no more use: free its memory.
  failing.signal.addEventListener('abort', () => worker.terminate());
  worker.addEventListener('error', (event) =>
    failing.abort(
      // A script that does not load, as for a 404 or a Content Security Policy, gives no message.
      workerFailed(
        event.message || 'its script did not load',
        event.error ?? event,
      ),
    ),
  );
}

/**
 * Bundles for serving the DuckDB-WASM files from your own origin instead of jsDelivr. The
 * worker then starts from your origin, so a Content Security Policy needs no `blob:`; it still
 * needs `'wasm-unsafe-eval'` in `script-src` for DuckDB to compile.
 *
 * Copy the files into the build output with an asset entry in `project.json` (Nx) or
 * `angular.json`:
 *
 * ```json
 * {
 *   "glob": "duckdb-{mvp,eh,base,browser-mvp.worker,browser-eh.worker,browser-base.worker}.{wasm,js}",
 *   "input": "node_modules/@duckdb/duckdb-wasm/dist",
 *   "output": "duckdb"
 * }
 * ```
 *
 * @param baseUrl Folder the files are served from, relative to the document's base URL.
 */
export function selfHostedBundles(baseUrl = 'duckdb/'): DuckDBBundles {
  const base = baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`;
  const bundle = (name: 'mvp' | 'eh' | 'base') => ({
    mainModule: `${base}duckdb-${name}.wasm`,
    mainWorker: `${base}duckdb-browser-${name}.worker.js`,
  });
  // DuckDB-WASM reads the names it knows: `base` from DuckDB 2 on, the others before.
  const bundles = {
    mvp: bundle('mvp'),
    eh: bundle('eh'),
    base: bundle('base'),
  };
  return bundles;
}
