const { chain, noop } = require('@angular-devkit/schematics');
const {
  NodePackageInstallTask,
  RunSchematicTask,
} = require('@angular-devkit/schematics/tasks');
const {
  ExistingBehavior,
  InstallBehavior,
  addDependency,
  addRootProvider,
  readWorkspace,
  updateWorkspace,
} = require('@schematics/angular/utility');
const { peerDependencies } = require('../../package.json');

const DUCKDB = '@duckdb/duckdb-wasm';
const DOCS = 'https://pawel-li.github.io/ngx-duckkit/guide/loading-data';

const FILES =
  'duckdb-{mvp,eh,base,browser-mvp.worker,browser-eh.worker,browser-base.worker}.{wasm,js}';

// `ng add ngx-duckkit` adds DuckDB-WASM to package.json and provideDuckDB() to the app. With
// --self-host, the app also serves the files that DuckDB would download from elsewhere.
exports.ngAdd =
  ({ project, selfHost = false }) =>
  async (tree, context) => {
    const { projects } = await readWorkspace(tree);
    const name = project ?? firstApp(projects);
    const app = projects.get(name);
    if (app?.extensions.projectType !== 'application') {
      const problem = name ? `"${name}" is not an app` : 'There is no app';
      throw new Error(
        `${problem} in this workspace. Give the name of one with --project.`,
      );
    }
    const folder = `${app.root ? `${app.root}/` : ''}public`;

    return chain([
      addDependency(DUCKDB, duckdbVersion(tree), {
        existing: ExistingBehavior.Skip,
        install: InstallBehavior.None,
      }),
      provides(tree, app)
        ? () => context.logger.info(alreadyThere(name, selfHost))
        : addRootProvider(name, ({ code, external }) => {
            const provide = external('provideDuckDB', 'ngx-duckkit');
            const bundles = external('selfHostedBundles', 'ngx-duckkit');
            return selfHost
              ? code`${provide}({ bundles: ${bundles}('duckdb/'), extensions: 'duckdb/extensions/' })`
              : code`${provide}()`;
          }),
      selfHost ? serveDuckDB(name, folder) : noop(),
      () => {
        const installed = context.addTask(new NodePackageInstallTask());
        if (selfHost) {
          const extensions = { path: `${folder}/duckdb/extensions` };
          // It asks the DuckDB that is installed for its version.
          context.addTask(
            new RunSchematicTask('ngx-duckkit', 'extensions', extensions),
            [installed],
          );
        }
        context.logger.info(`Next, load your data: ${DOCS}`);
      },
    ]);
  };

function firstApp(projects) {
  for (const [name, { extensions }] of projects)
    if (extensions.projectType === 'application') return name;
  return undefined;
}

/** Whether the app has it, as when this runs again. */
function provides(tree, { root, sourceRoot = `${root}/src` }) {
  let found = false;
  tree.getDir(sourceRoot).visit((file) => {
    if (!found && file.endsWith('.ts') && !file.endsWith('.spec.ts'))
      found = tree.readText(file).includes('provideDuckDB(');
  });
  return found;
}

function alreadyThere(name, selfHost) {
  const options = selfHost
    ? ` Give it { bundles: selfHostedBundles('duckdb/'), extensions: 'duckdb/extensions/' }.`
    : '';
  return `${name} has provideDuckDB() already.${options}`;
}

/** What `npm install` would write for the one that is installed, or else what this library takes. */
function duckdbVersion(tree) {
  const manifest = `node_modules/${DUCKDB}/package.json`;
  return tree.exists(manifest)
    ? `^${tree.readJson(manifest).version}`
    : peerDependencies[DUCKDB];
}

/** Has the build copy DuckDB's files, and the folder with its extensions if it does not yet. */
function serveDuckDB(name, folder) {
  const input = `node_modules/${DUCKDB}/dist`;
  return updateWorkspace(({ projects }) => {
    const build = projects.get(name).targets.get('build');
    const assets = build.options?.assets ?? [];
    const copies = (path) =>
      assets.some(
        (asset) => (asset.input ?? asset).replace(/\/$/, '') === path,
      );
    build.options = {
      ...build.options,
      assets: [
        ...assets,
        ...(copies(folder) ? [] : [{ glob: '**/*', input: folder }]),
        ...(copies(input) ? [] : [{ glob: FILES, input, output: 'duckdb' }]),
      ],
    };
  });
}
