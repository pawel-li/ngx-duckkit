const { chain, noop } = require('@angular-devkit/schematics');
const { NodePackageInstallTask } = require('@angular-devkit/schematics/tasks');
const {
  ExistingBehavior,
  InstallBehavior,
  addDependency,
} = require('@schematics/angular/utility');

const TAILWIND_MERGE = 'tailwind-merge';

// `ng generate ngx-duckkit:copy sql-editor` puts the source of the styled component in the app.
// The copy imports only what the package exports and `tailwind-merge`, so it needs no changes to work.
exports.copy =
  ({ name, path }) =>
  (tree, context) => {
    const source = tree.getDir(`node_modules/ngx-duckkit-${name}/source`);
    if (source.subfiles.length === 0) {
      throw new Error(
        `ngx-duckkit-${name} is not installed. Run: npm install ngx-duckkit-${name}`,
      );
    }
    for (const file of source.subfiles) {
      // Fails when the file exists, so that edits are never lost.
      tree.create(`${path}/${file}`, source.file(file).content);
      context.logger.info(`Import it from ${path}/${file}.`);
    }
    if (!tree.exists('package.json')) return noop();

    const beforeManifest = tree.readText('package.json');
    return chain([
      addDependency(TAILWIND_MERGE, tailwindMergeVersion(tree, name), {
        existing: ExistingBehavior.Skip,
        install: InstallBehavior.None,
      }),
      (currentTree, taskContext) => {
        if (currentTree.readText('package.json') !== beforeManifest)
          taskContext.addTask(new NodePackageInstallTask());
      },
    ]);
  };

function tailwindMergeVersion(tree, name) {
  const installed = `node_modules/${TAILWIND_MERGE}/package.json`;
  if (tree.exists(installed)) return `^${tree.readJson(installed).version}`;
  const pkg = `node_modules/ngx-duckkit-${name}/package.json`;
  if (tree.exists(pkg)) {
    const range = tree.readJson(pkg).peerDependencies?.[TAILWIND_MERGE];
    if (range) return range;
  }
  return '^3.0.0';
}
