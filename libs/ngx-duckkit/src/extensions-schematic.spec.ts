import { Tree } from '@angular-devkit/schematics';
import {
  SchematicTestRunner,
  UnitTestTree,
} from '@angular-devkit/schematics/testing';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { startBlockingDuckDB } from './testing/node-duckdb';

// Each run starts the DuckDB that is installed, to ask for its version.
vi.setConfig({ testTimeout: 30_000 });

const COLLECTION = join(
  process.cwd(),
  'libs/ngx-duckkit/schematics/collection.json',
);
const FOLDER = 'public/duckdb/extensions';
const DUCKDB_DIST = dirname(
  createRequire(import.meta.url).resolve(
    '@duckdb/duckdb-wasm/dist/duckdb-node-blocking.cjs',
  ),
);
const PLATFORMS = existsSync(join(DUCKDB_DIST, 'duckdb-mvp.wasm'))
  ? ['wasm_eh', 'wasm_mvp']
  : ['wasm_eh'];

describe('ng generate ngx-duckkit:extensions', () => {
  /** The version of the DuckDB in node_modules. */
  let version: string;
  let app: UnitTestTree;
  let downloads: string[];
  const generate = (options: object = {}) =>
    new SchematicTestRunner('ngx-duckkit', COLLECTION).runSchematic(
      'extensions',
      options,
      app,
    );
  const file = (
    name: string,
    of = version,
    folder = FOLDER,
    platform = 'wasm_eh',
  ) => `/${folder}/${of}/${platform}/${name}.duckdb_extension.wasm`;
  const filesFor = (names: string[], of = version, folder = FOLDER) =>
    PLATFORMS.flatMap((platform) =>
      names.map((name) => file(name, of, folder, platform)),
    ).sort();
  const urlsFor = (names: string[], of = version) =>
    PLATFORMS.flatMap((platform) =>
      names.map(
        (name) =>
          `https://extensions.duckdb.org/${of}/${platform}/${name}.duckdb_extension.wasm`,
      ),
    ).sort();

  beforeAll(async () => {
    version = (await startBlockingDuckDB()).getVersion();
  }, 60_000);

  beforeEach(() => {
    app = new UnitTestTree(Tree.empty());
    downloads = [];
    vi.stubGlobal('fetch', async (url: string) => {
      downloads.push(url);
      const name = /(\w+)\.duckdb_extension/.exec(url)?.[1];
      return name === 'missing'
        ? new Response('', { status: 404 })
        : new Response(`${name} for ${version}`);
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('puts the readers of Parquet and JSON in the app, where the DuckDB that is installed looks', async () => {
    const result = await generate();

    expect(result.files.sort()).toEqual(filesFor(['json', 'parquet']));
    expect(result.readText(file('parquet'))).toBe(`parquet for ${version}`);
    expect(downloads.sort()).toEqual(urlsFor(['json', 'parquet']));
  });

  it('takes other names, and another folder', async () => {
    const result = await generate({
      names: 'icu, json',
      path: 'projects/admin/public/ext',
    });
    expect(result.files.sort()).toEqual(
      filesFor(['icu', 'json'], version, 'projects/admin/public/ext'),
    );
  });

  it('keeps the others when it adds one', async () => {
    app = await generate();
    const result = await generate({ names: 'icu' });
    expect(result.files.sort()).toEqual(filesFor(['icu', 'json', 'parquet']));
  });

  it('replaces the files of another version by the same ones for this one', async () => {
    app.create(file('icu', 'v1.0.0'), 'old');
    app.create(file('parquet', 'v1.0.0'), 'old');
    app.create(file('parquet', version, FOLDER, 'wasm_old'), 'old');
    app.create(`/${FOLDER}/README.md`, 'mine');
    const result = await generate();

    expect(result.files.sort()).toEqual(
      [`/${FOLDER}/README.md`, ...filesFor(['icu', 'parquet'])].sort(),
    );
    expect(result.readText(file('icu'))).toBe(`icu for ${version}`);
  });

  it('skips files that are already present for the installed version and platforms', async () => {
    app.create(file('icu'), 'existing');
    const result = await generate();

    expect(result.files.sort()).toEqual(filesFor(['icu']));
    expect(result.readText(file('icu'))).toBe('existing');
    const missingPlatforms = PLATFORMS.filter(
      (platform) => platform !== 'wasm_eh',
    );
    expect(downloads.sort()).toEqual(
      missingPlatforms
        .map(
          (platform) =>
            `https://extensions.duckdb.org/${version}/${platform}/icu.duckdb_extension.wasm`,
        )
        .sort(),
    );
  });

  it('re-downloads existing files when --force is passed', async () => {
    app.create(file('icu'), 'damaged');
    const result = await generate({ force: true });

    expect(result.files.sort()).toEqual(filesFor(['icu']));
    expect(result.readText(file('icu'))).toBe(`icu for ${version}`);
    expect(downloads.sort()).toEqual(urlsFor(['icu']));
  });

  it('changes nothing when one does not download, and says which', async () => {
    app.create(file('icu', 'v1.0.0'), 'old');
    await expect(generate({ names: 'json,missing' })).rejects.toThrow(
      `https://extensions.duckdb.org/${version}/wasm_eh/missing.duckdb_extension.wasm gave HTTP 404. Is "missing" an extension of DuckDB ${version}?`,
    );
    expect(app.files).toEqual([file('icu', 'v1.0.0')]);
  });

  it.each(['../json', 'parquet json', 'parquet,,json', ''])(
    'refuses %j as a name',
    async (names) => {
      await expect(generate({ names })).rejects.toThrow(
        'is not the name of an extension. Put commas between them',
      );
      expect(downloads).toEqual([]);
    },
  );
});
