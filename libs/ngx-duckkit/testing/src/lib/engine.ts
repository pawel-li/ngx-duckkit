import { nodeBuiltin, nodeProcess } from './node';
import type { BlockingDuckDB, DuckDBNodeModule, NodeRequire } from './types';

/** DuckDB-WASM's synchronous build for Node, which every version has. */
const NODE_BUILD = '@duckdb/duckdb-wasm/dist/duckdb-node-blocking.cjs';

/** `require` from where `@duckdb/duckdb-wasm` is installed, and the folder of its `.wasm` files. */
export function locateDuckDB(): { require: NodeRequire; dist: string } {
  // Next to this package, which also finds a peer dependency that pnpm keeps out of the app's
  // node_modules. A bundler may have moved this code, so then from where the tests run.
  const { createRequire } = nodeBuiltin('module');
  for (const from of [import.meta.url, `${nodeProcess().cwd()}/`]) {
    try {
      const require = createRequire(from);
      const build = require.resolve(NODE_BUILD);
      return { require, dist: nodeBuiltin('path').dirname(build) };
    } catch {
      // Not from here.
    }
  }
  throw new Error(
    `[ngx-duckkit] Cannot find @duckdb/duckdb-wasm from ${nodeProcess().cwd()}. Install it, and run the tests from the folder whose package.json lists it.`,
  );
}

/** The names of the files that `@duckdb/duckdb-wasm` ships in its `dist` folder. */
export function duckdbDistFiles(): string[] {
  return nodeBuiltin('fs').readdirSync(locateDuckDB().dist);
}

/**
 * Starts DuckDB-WASM's synchronous Node build, which needs no Web Worker: the same engine as in
 * the browser. It takes about 0.3 s.
 */
export async function startBlockingDuckDB(): Promise<BlockingDuckDB> {
  const { require, dist } = locateDuckDB();
  const duckdb = require(NODE_BUILD) as DuckDBNodeModule;
  const { join } = nodeBuiltin('path');
  const bundle = (name: string) => ({
    mainModule: join(dist, `duckdb-${name}.wasm`),
    mainWorker: '',
  });
  // DuckDB-WASM reads the names it knows: `base` from DuckDB 2 on, the others before.
  const bundles = {
    mvp: bundle('mvp'),
    eh: bundle('eh'),
    base: bundle('base'),
  };

  const db = await duckdb.createDuckDB(
    bundles,
    new duckdb.VoidLogger(),
    duckdb.NODE_RUNTIME,
  );
  await db.instantiate();
  return db;
}

/** An engine with an empty database, for the next test that needs one. */
let idle: BlockingDuckDB | undefined;
/** Engines whose WebAssembly crashed. */
const broken = new WeakSet<BlockingDuckDB>();

/** Keeps an engine from being used by another test, after a crash that may have left its memory damaged. */
export function discardEngine(engine: BlockingDuckDB): void {
  broken.add(engine);
}

/** An engine that nothing else uses, with an empty database: the idle one, or a new one. */
export async function takeEngine(): Promise<BlockingDuckDB> {
  const engine = idle;
  idle = undefined;
  return engine ?? startBlockingDuckDB();
}

/**
 * Empties an engine and keeps it for the next test. A new database takes about 10 ms, a new
 * engine 0.3 s. One engine is kept; a second one, as for two injectors at once, is let go.
 */
export function returnEngine(engine: BlockingDuckDB): void {
  if (broken.has(engine)) return;
  try {
    // Tables, settings and connections go with the database, but registered files do not.
    engine.reset();
    engine.dropFiles();
    idle = engine;
  } catch {
    // It no longer works: the next test starts a new one.
  }
}
