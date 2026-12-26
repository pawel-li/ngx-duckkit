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
    const beforeManifest = tree.exists('package.json')
      ? tree.readText('package.json')
      : '';
    const existing = provides(tree, app);

    return chain([
      addDependency(DUCKDB, duckdbVersion(tree), {
        existing: ExistingBehavior.Skip,
        install: InstallBehavior.None,
      }),
      existing.found
        ? () =>
            context.logger.info(
              alreadyThere(name, selfHost, existing.selfHosted),
            )
        : addRootProvider(name, ({ code, external }) => {
            const provide = external('provideDuckDB', 'ngx-duckkit');
            if (!selfHost) return code`${provide}()`;
            const bundles = external('selfHostedBundles', 'ngx-duckkit');
            return code`${provide}({ bundles: ${bundles}('duckdb/'), extensions: 'duckdb/extensions/' })`;
          }),
      selfHost ? serveDuckDB(name, folder) : noop(),
      (currentTree, taskContext) => {
        const afterManifest = currentTree.exists('package.json')
          ? currentTree.readText('package.json')
          : '';
        const installed =
          beforeManifest !== afterManifest
            ? taskContext.addTask(new NodePackageInstallTask())
            : undefined;
        if (selfHost) {
          const extensions = { path: `${folder}/duckdb/extensions` };
          // It asks the DuckDB that is installed for its version.
          taskContext.addTask(
            new RunSchematicTask('ngx-duckkit', 'extensions', extensions),
            installed ? [installed] : [],
          );
        }
        taskContext.logger.info(`Next, load your data: ${DOCS}`);
      },
    ]);
  };

function firstApp(projects) {
  for (const [name, { extensions }] of projects)
    if (extensions.projectType === 'application') return name;
  return undefined;
}

/** Whether the app has provideDuckDB(), and whether it already configures self-hosted bundles and extensions. */
function provides(tree, { root, sourceRoot = `${root}/src` }) {
  let found = false;
  let selfHosted = false;
  tree.getDir(sourceRoot).visit((file) => {
    if (!file.endsWith('.ts') || file.endsWith('.spec.ts')) return;
    const text = tree.readText(file);
    let from = 0;
    for (;;) {
      const at = text.indexOf('provideDuckDB(', from);
      if (at < 0) break;
      found = true;
      const args = callArguments(text, at + 'provideDuckDB('.length);
      if (
        /\bbundles(?:\s*:|\s*[,}])/.test(args) &&
        /\bextensions(?:\s*:|\s*[,}])/.test(args)
      )
        selfHosted = true;
      from = at + 'provideDuckDB('.length;
    }
  });
  return { found, selfHosted };
}

function callArguments(text, start) {
  let depth = 1;
  for (let i = start; i < text.length; i += 1) {
    if (text[i] === '(') depth += 1;
    else if (text[i] === ')') {
      depth -= 1;
      if (depth === 0) return text.slice(start, i);
    }
  }
  return text.slice(start);
}

function alreadyThere(name, selfHost, selfHosted) {
  const options =
    selfHost && !selfHosted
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
