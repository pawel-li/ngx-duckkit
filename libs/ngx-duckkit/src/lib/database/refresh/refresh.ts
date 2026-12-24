import { runInInjectionContext } from '@angular/core';
import { DUCKKIT_ERROR_CODE } from '../../core/errors/constants';
import { DuckkitError } from '../../core/errors/errors';
import { toSqlQuery } from '../../core/sql/sql';
import { abortable, throwIfAborted } from '../../core/tasks/tasks';
import { tableName } from '../catalog/catalog';
import { mergeChanges } from '../changes/changes';
import { SqlQueryError, reasonOf } from '../duckdb/errors';
import {
  createTable,
  download,
  getFile,
  isEmptyArray,
  optionsOf,
} from '../tables/tables';
import {
  DuckDBIncrementalRefresh,
  DuckDBTableFile,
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
  /** The last load of the whole table that is under way. */
  readonly #loading = new Map<string, Promise<void>>();

  constructor(host: RefreshHost) {
    this.#host = host;
  }

  async refresh(name: string, { full }: RefreshOptions): Promise<void> {
    const { tables, start, destroyed } = this.#host;
    if (!Object.hasOwn(tables, name)) {
      throw new DuckkitError(
        DUCKKIT_ERROR_CODE.UNKNOWN_TABLE,
        `[ngx-duckkit] There is no table "${name}" in the tables of provideDuckDB().`,
      );
    }
    const call = ++this.#calls;
    const session = await start();
    const { db, connection, failure, schema } = session;
    const signals = [failure, destroyed];
    const stop = new AbortController();
    const refresh: Refresh = {
      name,
      call,
      options: optionsOf(tables[name]),
      session,
      target: {
        db,
        schema,
        query: (text) =>
          connection.query(text).catch((cause: unknown) => {
            throw new SqlQueryError(toSqlQuery(text), cause);
          }),
      },
      signals,
      stop: stop.signal,
    };
    try {
      if (!full && (await this.#merge(refresh))) return;
      const loading = this.#load(refresh);
      this.#loading.set(name, loading);
      await loading.finally(() => {
        if (this.#loading.get(name) === loading) this.#loading.delete(name);
      });
    } catch (cause) {
      throwIfAborted(signals);
      throw new DuckkitError(
        DUCKKIT_ERROR_CODE.REFRESH_FAILED,
        `[ngx-duckkit] The table "${name}" did not refresh: ${reasonOf(cause)}`,
        { cause },
      );
    } finally {
      stop.abort();
    }
  }

  /** Loads the whole table. */
  async #load(refresh: Refresh): Promise<void> {
    const { name, options, session, target, signals } = refresh;
    const loadedAt = Date.now();
    const file = await this.#getFile(refresh, options.source);
    await session.queue.run(async () => {
      if (this.#isLate(refresh)) return;
      await session.loads.replace(name, options, loadedAt, async () => {
        let since: string | undefined;
        if (isEmptyArray(file))
          // It does not say what the columns are, so the table keeps its own.
          await target.query(`DELETE FROM ${tableName(name, target.schema)}`);
        else
          since = await createTable(
            name,
            file,
            target,
            signals,
            options.incremental,
          );
        this.#finish(refresh, true);
        return since;
      });
    }, signals);
  }

  /** Merges the rows that changed into the table. Gives `false` when it has to be loaded as a whole. */
  async #merge(refresh: Refresh): Promise<boolean> {
    const { name, options, session, target, signals } = refresh;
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
      const merged =
        file.data.byteLength === 0 || isEmptyArray(file)
          ? { changed: false, since }
          : await mergeChanges(name, file, incremental, target, signals);
      if (!merged) return false;
      this.#finish(refresh, merged.changed);
      await session.loads.set(name, options, {
        loadedAt,
        // Changes without a version leave it where it was.
        since: merged.since ?? since,
      });
      return true;
    }, signals);
  }

  #getChanges(
    refresh: Refresh,
    { changes }: DuckDBIncrementalRefresh,
    since: string,
  ): Promise<DuckDBTableFile> {
    const source = runInInjectionContext(this.#host.injector, () =>
      changes(since),
    );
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

  /** Whether one that was called later was faster, so that the table has newer rows. */
  #isLate({ name, call }: Refresh): boolean {
    return (this.#done.get(name) ?? 0) > call;
  }

  #finish({ name, call }: Refresh, changed: boolean): void {
    this.#done.set(name, call);
    if (changed) this.#host.changed(name);
  }
}
