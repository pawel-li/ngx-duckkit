import { NgZone, runInInjectionContext } from '@angular/core';
import { DUCKKIT_ERROR_CODE } from '../../core/errors/constants';
import { DuckkitError, isTabClosed } from '../../core/errors/errors';
import { toSqlQuery } from '../../core/sql/sql';
import { abortable, throwIfAborted } from '../../core/tasks/tasks';
import { tableName } from '../catalog/catalog';
import { decodeCsv, isCsv, readTelling, tellRejectedRows } from '../csv/csv';
import { SqlQueryError, reasonOf } from '../errors/errors';
import { isEmptyArray } from '../files/files';
import { DuckDBTableFile } from '../files/types';
import { createTable, download, getFile, optionsOf } from '../tables/tables';
import { checkEngine } from '../session/session';
import {
  DuckDBIncrementalRefresh,
  DuckDBTableOptions,
  DuckDBTableSource,
} from '../tables/types';
import { Refresh, RefreshHost, RefreshOptions } from './types';

/**
 * Brings `tables` up to date with the server, while queries go on with the rows that are there:
 * with the whole file, or with only the rows that changed.
 */
export class TableRefresher {
  readonly #host: RefreshHost;
  /** Counts the calls, and notes the last one whose rows each table has. */
  #calls = 0;
  readonly #done = new Map<string, number>();
  /** The columns of each table that held text before a refresh. */
  readonly #texts = new Map<string, Set<string>>();
  /** The last load of the whole table that is under way. */
  readonly #loading = new Map<string, Promise<void>>();

  constructor(host: RefreshHost) {
    this.#host = host;
  }

  async refresh(
    name: string,
    { full, ifOld }: RefreshOptions & { readonly ifOld?: boolean | undefined },
  ): Promise<void> {
    const { tables, tabs, start, destroyed } = this.#host;
    const table = Object.hasOwn(tables, name) ? tables[name] : undefined;
    if (!table) {
      throw new DuckkitError(
        DUCKKIT_ERROR_CODE.UNKNOWN_TABLE,
        `[ngx-duckkit] There is no table "${name}" in the tables of provideDuckDB().`,
      );
    }
    const call = ++this.#calls;
    const options = optionsOf(table);
    this.#host.onRefresh?.(name, true);
    try {
      for (;;) {
        const { session, refreshed } = await start(name);
        if (refreshed) {
          // What still shows the rows from before a restart follows.
          this.#host.begin([name])(true);
          return;
        }
        const { queue, loads, failure } = session;
        const signals = [failure, destroyed];
        const run = async () => {
          // Another tab may have refreshed the table while this one waited.
          if (tabs) await queue.run(() => loads.read(), signals);
          if (ifOld && !loads.isOld(name, options)) return;
          await this.#run({ name, call, options, session, signals }, full);
        };
        try {
          await (tabs ? tabs.alone(`refresh:${name}`, run, signals) : run());
          return;
        } catch (cause) {
          // The next tab that runs DuckDB can do it all the same.
          if (isTabClosed(failure.reason)) continue;
          throwIfAborted(signals);
          throw new DuckkitError(
            DUCKKIT_ERROR_CODE.REFRESH_FAILED,
            `[ngx-duckkit] The table "${name}" did not refresh: ${reasonOf(cause)}`,
            { cause },
          );
        }
      }
    } finally {
      this.#host.onRefresh?.(name, false);
    }
  }

  async #run(
    call: Omit<Refresh, 'target' | 'stop'>,
    full: boolean | undefined,
  ): Promise<void> {
    const { name, session } = call;
    const { db, connection, schema } = session;
    const query = (text: string) =>
      connection.query(text).catch((cause: unknown) => {
        throw new SqlQueryError(toSqlQuery(text), cause);
      });
    const stop = new AbortController();
    const refresh: Refresh = {
      ...call,
      target: { db, schema, query },
      stop: stop.signal,
    };
    try {
      if (!full && (await this.#merge(refresh))) return;
      const loading = this.#load(refresh);
      this.#loading.set(name, loading);
      await loading.finally(() => {
        if (this.#loading.get(name) === loading) this.#loading.delete(name);
      });
    } finally {
      stop.abort();
    }
  }

  /** Loads the whole table. */
  async #load(refresh: Refresh): Promise<void> {
    const { name, call, options, session, target, signals } = refresh;
    const loadedAt = Date.now();
    const file = await this.#getFile(refresh, options.source);
    await session.queue.run(async () => {
      if (this.#isLate(refresh)) return;
      await this.#write(refresh, (end) =>
        session.loads.replace(name, options, loadedAt, async (replaced) => {
          let since: string | undefined;
          if (isEmptyArray(file)) {
            // It does not say what the columns are, so the table keeps its own.
            await target.query(`DELETE FROM ${tableName(name, target.schema)}`);
            replaced();
          } else {
            since = await createTable(
              name,
              file,
              options,
              target,
              signals,
              this.#host.injector,
              this.#textsOf(name, options),
              replaced,
            );
          }
          this.#done.set(name, call);
          end(true);
          return since;
        }),
      );
    }, signals);
  }

  /** Merges the rows that changed into the table. Gives `false` when it has to be loaded as a whole. */
  async #merge(refresh: Refresh): Promise<boolean> {
    const { name, call, options, session, target, signals } = refresh;
    const { incremental } = options;
    if (!incremental) return false;
    // A load of the whole table that is under way says anew what is missing.
    const loading = this.#loading.get(name)?.catch(() => undefined);
    if (loading) await abortable(loading, signals);
    const since = session.loads.since(name);
    if (since === undefined) return false;

    const loadedAt = Date.now();
    const file = await this.#getChanges(refresh, incremental, since);
    return session.queue.run(async () => {
      if (this.#isLate(refresh)) return true;
      return this.#write(refresh, async (end) => {
        // The changes may be in JSON, also of a table from a CSV file.
        const changes = decodeCsv(file, options.csv);
        const { result: merged, rejected } = await readTelling(
          { ...options, csv: isCsv(file.format) ? changes.csv : undefined },
          target.query,
          (csv) => incremental.merge(name, changes.file, target, signals, csv),
        );
        if (!merged) return false;
        this.#done.set(name, call);
        end(merged.changed);
        await session.loads.set(name, options, {
          loadedAt,
          // Changes without a version leave it where it was.
          since: merged.since ?? session.loads.since(name) ?? since,
        });
        tellRejectedRows(options, rejected, this.#host.injector, signals);
        return true;
      });
    }, signals);
  }

  /** Runs what may change the table. That says with `end` whether it has, as soon as it knows. */
  async #write<T>(
    { name, session, signals }: Refresh,
    write: (end: (changed: boolean) => void) => Promise<T>,
  ): Promise<T> {
    const end = this.#host.begin([name]);
    try {
      // DuckDB-WASM leaves it open when the worker fails.
      return await abortable(write(end), signals);
    } catch (error) {
      await checkEngine(session, error, signals);
      throw error;
    } finally {
      // DuckDB may have done it, and ended before it said so.
      end(session.failure.aborted);
    }
  }

  #getChanges(
    refresh: Refresh,
    { changes }: DuckDBIncrementalRefresh,
    since: string,
  ): Promise<DuckDBTableFile> {
    const { injector } = this.#host;
    const source = injector
      .get(NgZone)
      .run(() => runInInjectionContext(injector, () => changes(since)));
    return this.#getFile(refresh, source);
  }

  #getFile(
    { signals, stop }: Refresh,
    source: DuckDBTableSource,
  ): Promise<DuckDBTableFile> {
    const file =
      typeof source === 'string'
        ? download(source, stop)
        : getFile(source, { signal: stop, refresh: true }, this.#host.injector);
    return abortable(file, signals);
  }

  /**
   * For a table whose columns keep their types. Not with `incremental`: it loads the whole table
   * just to get new types, once a change does not fit the old ones.
   */
  #textsOf(
    name: string,
    { incremental }: DuckDBTableOptions,
  ): Set<string> | undefined {
    if (incremental) return undefined;
    const texts = this.#texts.get(name) ?? new Set();
    this.#texts.set(name, texts);
    return texts;
  }

  /** Whether one that was called later was faster, so that the table has newer rows. */
  #isLate({ name, call }: Refresh): boolean {
    return (this.#done.get(name) ?? 0) > call;
  }
}
