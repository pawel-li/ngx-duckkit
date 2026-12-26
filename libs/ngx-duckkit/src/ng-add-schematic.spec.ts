import {
  SchematicTestRunner,
  UnitTestTree,
} from '@angular-devkit/schematics/testing';
import { join } from 'node:path';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';

const COLLECTION = join(
  process.cwd(),
  'libs/ngx-duckkit/schematics/collection.json',
);
const DUCKDB = '@duckdb/duckdb-wasm';
const CONFIG = 'src/app/app.config.ts';

describe('ng add ngx-duckkit', () => {
  /** What `ng new` makes. */
  let created: UnitTestTree;
  let app: UnitTestTree;
  let runner: SchematicTestRunner;
  const angular = new SchematicTestRunner(
    '@schematics/angular',
    join(process.cwd(), 'node_modules/@schematics/angular/collection.json'),
  );
  const newApp = (options: object, tree?: UnitTestTree) =>
    angular.runSchematic(
      'application',
      { name: 'shop', skipInstall: true, ...options },
      tree,
    );
  const ngAdd = (options: object = {}) =>
    runner.runSchematic('ng-add', options, app);
  const messages = () => {
    const all: string[] = [];
    runner.logger.subscribe(({ message }) => all.push(message));
    return all;
  };
  const buildOf = (tree: UnitTestTree, project: string) =>
    (
      tree.readJson('angular.json') as unknown as {
        projects: Record<
          string,
          { architect: { build: { options: { assets: object[] } } } }
        >;
      }
    ).projects[project].architect.build.options;
  const dependencies = (tree: UnitTestTree) =>
    (
      tree.readJson('package.json') as unknown as {
        dependencies: Record<string, string>;
      }
    ).dependencies;

  beforeAll(async () => {
    created = await angular.runSchematic('workspace', {
      name: 'workspace',
      version: '22.0.0',
      newProjectRoot: 'projects',
    });
    created = await newApp({ projectRoot: '' }, created);
  }, 120_000);

  beforeEach(() => {
    app = new UnitTestTree(created.branch());
    runner = new SchematicTestRunner('ngx-duckkit', COLLECTION);
  });

  it('adds DuckDB-WASM to package.json and provideDuckDB() to the app, and installs', async () => {
    const result = await ngAdd();

    const config = result.readText(CONFIG);
    expect(config).toContain(`import { provideDuckDB } from 'ngx-duckkit';`);
    expect(config).toMatch(/providers: \[[^]*provideDuckDB\(\)[^]*\]/);
    // As its package.json has it, when nothing is installed yet.
    expect(dependencies(result)[DUCKDB]).toBe('^1.29.0 || ^1.33.1-dev0');
    expect(runner.tasks.map(({ name }) => name)).toEqual(['node-package']);
    expect(buildOf(result, 'shop')).toEqual(buildOf(created, 'shop'));
  });

  it('writes the version that is installed, as npm install would', async () => {
    app.create(
      `node_modules/${DUCKDB}/package.json`,
      JSON.stringify({ name: DUCKDB, version: '1.33.1-dev57.0' }),
    );
    expect(dependencies(await ngAdd())[DUCKDB]).toBe('^1.33.1-dev57.0');
  });

  it('leaves the version that the app asks for', async () => {
    const manifest = app.readJson('package.json') as unknown as {
      dependencies: Record<string, string>;
    };
    manifest.dependencies[DUCKDB] = '1.33.1-dev136.0';
    app.overwrite('package.json', JSON.stringify(manifest));

    expect(dependencies(await ngAdd())[DUCKDB]).toBe('1.33.1-dev136.0');
  });

  it('changes nothing in an app that has provideDuckDB()', async () => {
    app = await ngAdd();
    const config = app.readText(CONFIG);
    runner = new SchematicTestRunner('ngx-duckkit', COLLECTION);
    const said = messages();

    expect((await ngAdd()).readText(CONFIG)).toBe(config);
    expect(said).toContain('shop has provideDuckDB() already.');
    expect(runner.tasks).toEqual([]);
  });

  it('does not take the word in a spec for the provider', async () => {
    app.create('src/app/orders.spec.ts', 'provideDuckDB()');
    expect((await ngAdd()).readText(CONFIG)).toContain('provideDuckDB()');
  });

  it('sets up an app with an NgModule', async () => {
    app = await newApp({ name: 'old', standalone: false }, app);
    const result = await ngAdd({ project: 'old' });

    const module = result.readText('projects/old/src/app/app-module.ts');
    expect(module).toMatch(/providers: \[[^]*provideDuckDB\(\)[^]*\]/);
    expect(result.readText(CONFIG)).not.toContain('provideDuckDB');
  });

  it('says so when the name is not that of an app', async () => {
    await expect(ngAdd({ project: 'missing' })).rejects.toThrow(
      '"missing" is not an app in this workspace. Give the name of one with --project.',
    );
    app = await angular.runSchematic(
      'library',
      { name: 'ui', skipInstall: true },
      app,
    );
    await expect(ngAdd({ project: 'ui' })).rejects.toThrow(
      '"ui" is not an app',
    );
  });

  describe('with --self-host', () => {
    const FILES = {
      glob: 'duckdb-{mvp,eh,base,browser-mvp.worker,browser-eh.worker,browser-base.worker}.{wasm,js}',
      input: `node_modules/${DUCKDB}/dist`,
      output: 'duckdb',
    };

    it('has the app serve every file that DuckDB downloads', async () => {
      const result = await ngAdd({ selfHost: true });

      const config = result.readText(CONFIG);
      expect(config).toMatch(
        /import \{ provideDuckDB, selfHostedBundles \} from 'ngx-duckkit';/,
      );
      expect(config).toContain(
        `provideDuckDB({ bundles: selfHostedBundles('duckdb/'), extensions: 'duckdb/extensions/' })`,
      );
      // The app copies its folder `public` already, where the extensions go.
      expect(buildOf(result, 'shop').assets).toEqual([
        { glob: '**/*', input: 'public' },
        FILES,
      ]);
    });

    it('gets the extensions once DuckDB is installed, for the app in question', async () => {
      app = await newApp({ name: 'admin' }, app);
      await ngAdd({ selfHost: true, project: 'admin' });

      expect(runner.tasks).toHaveLength(2);
      const [install, extensions] = runner.tasks;
      expect(install.name).toBe('node-package');
      expect(extensions).toMatchObject({
        name: 'run-schematic',
        options: {
          collection: 'ngx-duckkit',
          name: 'extensions',
          options: { path: 'projects/admin/public/duckdb/extensions' },
        },
      });
    });

    it('also copies the folder of the extensions in an app that has no public folder', async () => {
      const workspace = app.readJson('angular.json') as never as {
        projects: Record<
          string,
          { architect: { build: { options: { assets: unknown } } } }
        >;
      };
      workspace.projects['shop'].architect.build.options.assets = [
        'src/favicon.ico',
      ];
      app.overwrite('angular.json', JSON.stringify(workspace));

      const result = await ngAdd({ selfHost: true });
      expect(buildOf(result, 'shop').assets).toEqual([
        'src/favicon.ico',
        { glob: '**/*', input: 'public' },
        FILES,
      ]);
    });

    it('copies the files once when it runs again, and says what to give provideDuckDB()', async () => {
      app = await ngAdd();
      runner = new SchematicTestRunner('ngx-duckkit', COLLECTION);
      const said = messages();
      app = await ngAdd({ selfHost: true });
      expect(said).toContain(
        `shop has provideDuckDB() already. Give it { bundles: selfHostedBundles('duckdb/'), extensions: 'duckdb/extensions/' }.`,
      );
      expect(app.readText(CONFIG)).toContain('provideDuckDB()');

      app = await ngAdd({ selfHost: true });
      expect(buildOf(app, 'shop').assets).toEqual([
        { glob: '**/*', input: 'public' },
        FILES,
      ]);
    });

    it('omits the reminder and skips npm install when re-run on a self-hosted app', async () => {
      app = await ngAdd({ selfHost: true });
      runner = new SchematicTestRunner('ngx-duckkit', COLLECTION);
      const said = messages();

      await ngAdd({ selfHost: true });

      expect(said).toContain('shop has provideDuckDB() already.');
      expect(said.some((msg) => msg.includes('Give it { bundles:'))).toBe(
        false,
      );
      expect(runner.tasks).toHaveLength(1);
      expect(runner.tasks[0]).toEqual({
        name: 'run-schematic',
        options: {
          collection: 'ngx-duckkit',
          name: 'extensions',
          options: { path: 'public/duckdb/extensions' },
        },
      });
    });
  });
});
