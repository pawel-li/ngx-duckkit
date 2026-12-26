import type { AsyncDuckDB, DuckDBConfig } from '@duckdb/duckdb-wasm';
import { DUCKKIT_ERROR_CODE } from '../../core/errors/constants';
import { messageOf } from '../../core/errors/errors';
import { DuckDBStartError } from '../errors/errors';
import { DuckDBStorage } from '../instantiate/types';
import { runStatements } from '../statements/statements';
import { DatabaseTabs } from '../tabs/tabs';
import {
  IN_USE,
  READ_WRITE,
  RETRY_DELAYS,
  SHARED_RETRY_DELAYS,
  TRANSIENT,
} from './constants';
import { OpfsOptions } from './types';

/**
 * Keeps the database in a file in the browser's private storage (OPFS), so that its tables are
 * there after a reload. For the `storage` option of `provideDuckDB()`; without it, none of this
 * code is in your app.
 *
 * It needs DuckDB 2, which is `@duckdb/duckdb-wasm@next`: the versions before it lose the data.
 * `init` still runs on every start, so create tables with `IF NOT EXISTS`. One tab at a time can
 * have the file open, unless the database is `shared`. Starting fails with `storage-unsupported`
 * or `storage-in-use` rather than going on in memory.
 *
 * @example
 * ```ts
 * provideDuckDB({
 *   storage: opfs('app.db'),
 *   init: ({ connection }) =>
 *     connection.query('CREATE TABLE IF NOT EXISTS notes (text VARCHAR)'),
 * });
 * ```
 *
 * @param name The file's name: letters, digits, `.`, `_` and `-`.
 */
export function opfs(
  name: string,
  { shared = false }: OpfsOptions = {},
): DuckDBStorage {
  if (!/^\w[\w.-]*$/.test(name)) {
    throw new TypeError(
      `[ngx-duckkit] opfs() needs a file name of letters, digits, ".", "_" and "-", such as "app.db", not "${name}".`,
    );
  }
  return {
    open: async (db, config) => {
      await checkSupport(db);
      const file = { path: `opfs://${name}`, accessMode: READ_WRITE };
      await openFile(
        db,
        name,
        { ...config, ...file },
        shared ? SHARED_RETRY_DELAYS : RETRY_DELAYS,
      );
      await saveEveryWrite(db);
    },
    tabs: shared ? new DatabaseTabs(name) : undefined,
  };
}

async function checkSupport(db: AsyncDuckDB): Promise<void> {
  const version = await db.getVersion();
  const major = Number(/^v?(\d+)\./.exec(version)?.[1] ?? NaN);
  // Older ones take the writes, and have lost them after a reload.
  if (major < 2) {
    throw unsupported(
      `DuckDB ${version} does not keep data in OPFS. Install @duckdb/duckdb-wasm@next, which has DuckDB 2.`,
    );
  }
  try {
    await navigator.storage.getDirectory();
  } catch (cause) {
    // Some browsers refuse it in private windows, and all of them without HTTPS.
    throw unsupported(
      'This browser gives the page no private storage (OPFS). It needs HTTPS or localhost, and may be off in private windows or when site data is blocked.',
      cause,
    );
  }
}

async function openFile(
  db: AsyncDuckDB,
  name: string,
  config: DuckDBConfig,
  retryDelays: readonly number[],
): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await db.open(config);
    } catch (cause) {
      const failure = `${(cause as Error)?.name}: ${messageOf(cause)}`;
      const inUse = IN_USE.test(failure);
      if (!inUse && !TRANSIENT.test(failure)) throw cause;
      // A page that was just reloaded, or a worker that just ended, may let go a moment later.
      if (attempt < retryDelays.length) {
        if (db.isDetached?.()) throw cause;
        await new Promise((done) => setTimeout(done, retryDelays[attempt]));
        if (db.isDetached?.()) throw cause;
        continue;
      }
      if (!inUse) throw cause;
      throw new DuckDBStartError(
        DUCKKIT_ERROR_CODE.STORAGE_IN_USE,
        `[ngx-duckkit] The database "${name}" is open somewhere else, probably in another tab. Close it there and try again.`,
        { cause },
      );
    }
  }
}

/**
 * Makes DuckDB write each change to the file itself. By default it goes to a log (WAL) first,
 * which DuckDB-WASM reads the next time the file opens, and has lost the time after that.
 */
function saveEveryWrite(db: AsyncDuckDB): Promise<void> {
  return runStatements(
    db,
    // What an earlier page left in the log.
    'CHECKPOINT',
    `SET GLOBAL checkpoint_threshold = '0KB'`,
  );
}

function unsupported(message: string, cause?: unknown): DuckDBStartError {
  return new DuckDBStartError(
    DUCKKIT_ERROR_CODE.STORAGE_UNSUPPORTED,
    `[ngx-duckkit] ${message}`,
    { cause },
  );
}
