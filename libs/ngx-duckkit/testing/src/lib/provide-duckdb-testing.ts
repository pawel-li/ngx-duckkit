import {
  createEnvironmentInjector,
  DestroyRef,
  EnvironmentInjector,
  EnvironmentProviders,
  inject,
  makeEnvironmentProviders,
} from '@angular/core';
import type { AsyncDuckDB } from '@duckdb/duckdb-wasm';
import { DuckDB, provideDuckDB } from 'ngx-duckkit';
import { asyncDuckDB } from './async-duckdb';
import { returnEngine, takeEngine } from './engine';
import type { BlockingDuckDB, DuckDBTestingOptions } from './types';

/**
 * Provides `DuckDB` for tests that run in Node, such as Vitest with jsdom: `sqlResource()` and
 * `DuckDB.query()` run real SQL, with no browser and no Web Worker.
 *
 * Use it in place of `provideDuckDB()`. Each injector gets an empty database of its own, so
 * nothing passes from one test to the next, and `tables` and `init` run again for each.
 *
 * @example
 * ```ts
 * TestBed.configureTestingModule({
 *   providers: [
 *     provideDuckDBTesting({
 *       init: ({ connection }) =>
 *         connection.query(`CREATE TABLE orders AS SELECT 1 AS id, 250 AS amount`),
 *     }),
 *   ],
 * });
 * ```
 */
export function provideDuckDBTesting(
  options: DuckDBTestingOptions = {},
): EnvironmentProviders {
  return makeEnvironmentProviders([
    { provide: DuckDB, useFactory: () => createDuckDB(options) },
  ]);
}

/**
 * Creates the service in an injector of its own, as `instantiate` cannot tell which injector it
 * starts a database for: the same providers may be used by many tests.
 */
function createDuckDB({
  tables,
  init,
  bigint,
  log,
  extensions,
}: DuckDBTestingOptions): DuckDB {
  const database = new TestDatabase(extensions);
  const injector = createEnvironmentInjector(
    [
      provideDuckDB({
        tables,
        init,
        bigint,
        log,
        instantiate: () => database.start(),
      }),
    ],
    inject(EnvironmentInjector),
  );
  inject(DestroyRef).onDestroy(() => {
    injector.destroy();
    database.stop();
  });
  return injector.get(DuckDB);
}

/** The engine behind one `DuckDB` service, held from its first query until it is destroyed. */
class TestDatabase {
  readonly #extensions: string | undefined;
  #running: { db: AsyncDuckDB; engine: BlockingDuckDB } | undefined;
  #stopped = false;

  constructor(extensions?: string) {
    this.#extensions = extensions;
  }

  /** Called again when starting failed, as when `init` threw: it then starts from an empty database. */
  async start(): Promise<AsyncDuckDB> {
    this.#release();
    const engine = await takeEngine();
    const db = asyncDuckDB(engine, this.#extensions);
    this.#running = { db, engine };
    // The test ended while the engine started.
    if (this.#stopped) this.#release();
    return db;
  }

  stop(): void {
    this.#stopped = true;
    this.#release();
  }

  #release(): void {
    if (!this.#running) return;
    const { db, engine } = this.#running;
    this.#running = undefined;
    // Ends what the test left running before another test gets the engine.
    db.terminate().catch(() => undefined);
    returnEngine(engine);
  }
}
