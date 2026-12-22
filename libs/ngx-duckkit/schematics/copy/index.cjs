// `ng generate ngx-duckkit:copy sql-editor` puts the source of the styled component in the app.
// The copy imports only what the package exports, so it needs no changes to work.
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
  };
