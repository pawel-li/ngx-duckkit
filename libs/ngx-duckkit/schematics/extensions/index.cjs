const { existsSync } = require('node:fs');
const { createRequire } = require('node:module');
const { dirname, join } = require('node:path');

const SOURCE = 'https://extensions.duckdb.org';
const FILE = /\/([^/]+)\/([^/]+)\/(\w+)\.duckdb_extension\.wasm$/;

// `ng generate ngx-duckkit:extensions parquet,json` puts the files in the app that DuckDB would
// download from extensions.duckdb.org. They fit one version of DuckDB, so run it again, without
// names, after an upgrade: it replaces the files that are there.
exports.extensions =
  ({ names, path = 'public/duckdb/extensions', force = false }) =>
  async (tree, context) => {
    const { version, platforms } = await installedDuckDB();
    const found = [];
    tree.getDir(path).visit((file) => {
      const [, ofVersion, ofPlatform, name] = FILE.exec(file) ?? [];
      const fits = ofVersion === version && platforms.includes(ofPlatform);
      if (name) found.push({ file, name, fits });
    });

    const extensionNames = wanted(names, found);
    const targets = [];
    for (const platform of platforms) {
      for (const name of extensionNames) {
        const rel = `${version}/${platform}/${name}.duckdb_extension.wasm`;
        const dest = `${path}/${rel}`;
        if (!force && tree.exists(dest)) continue;
        targets.push({ rel, dest, name });
      }
    }

    const files = await Promise.all(
      targets.map(async ({ rel, dest, name }) => {
        const response = await fetch(`${SOURCE}/${rel}`);
        if (!response.ok) {
          throw new Error(
            `${SOURCE}/${rel} gave HTTP ${response.status}. Is "${name}" an extension of DuckDB ${version}?`,
          );
        }
        return [dest, Buffer.from(await response.arrayBuffer())];
      }),
    );

    // Once all are here. The DuckDB that is installed cannot use those of another version.
    for (const { file, fits } of found) if (!fits) tree.delete(file);
    for (const [file, content] of files) {
      if (tree.exists(file)) tree.overwrite(file, content);
      else tree.create(file, content);
      const size = (content.length / 1e6).toFixed(1);
      context.logger.info(`${file} (${size} MB)`);
    }
  };

function wanted(names, found) {
  const given = names?.split(',').map((name) => name.trim()) ?? [];
  if (given.length === 0) {
    const there = new Set(found.map(({ name }) => name));
    return there.size > 0 ? [...there] : ['parquet', 'json'];
  }
  for (const name of given) {
    if (!/^\w+$/.test(name)) {
      throw new Error(
        `"${name}" is not the name of an extension. Put commas between them, as in parquet,json,icu.`,
      );
    }
  }
  return given;
}

/** The version and the platforms of the DuckDB in node_modules, as it says itself. */
async function installedDuckDB() {
  const requireFrom = createRequire(join(process.cwd(), 'package.json'));
  let build;
  try {
    build = requireFrom.resolve(
      '@duckdb/duckdb-wasm/dist/duckdb-node-blocking.cjs',
    );
  } catch {
    throw new Error(
      '@duckdb/duckdb-wasm is not installed. Run: npm install @duckdb/duckdb-wasm',
    );
  }
  const duckdb = requireFrom(build);
  const dist = dirname(build);
  const bundle = (name) => ({
    mainModule: join(dist, `duckdb-${name}.wasm`),
    mainWorker: '',
  });
  const db = await duckdb.createDuckDB(
    // It reads the names it knows: `base` from DuckDB 2 on, the others before.
    { mvp: bundle('mvp'), eh: bundle('eh'), base: bundle('base') },
    new duckdb.VoidLogger(),
    duckdb.NODE_RUNTIME,
  );
  await db.instantiate();
  const [{ version, platform }] = db
    .connect()
    .query(
      'SELECT library_version AS version, platform FROM pragma_version(), pragma_platform()',
    )
    .toArray();
  const hasMvp = existsSync(join(dist, 'duckdb-mvp.wasm'));
  const platforms =
    hasMvp && platform === 'wasm_eh' ? ['wasm_eh', 'wasm_mvp'] : [platform];
  return { version, platforms };
}
