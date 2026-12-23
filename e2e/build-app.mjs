// Builds e2e/app the way a user's app is built: outside this workspace, with the packed libraries
// from dist/libs, and with a component copied into it. A file missing from the package, a wrong `exports` entry or a peer
// dependency range that does not fit fails here. The built app goes to dist/e2e, and once
// more, with the DuckDB-WASM that opfs() needs, to dist/e2e-duckdb2.
import { execSync } from 'node:child_process';
import {
  cpSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const { packages } = JSON.parse(
  readFileSync(join(root, 'package-lock.json'), 'utf8'),
);
// The versions this workspace uses, so a new release elsewhere cannot break the test.
const versions = (names) =>
  Object.fromEntries(
    names.map((name) => [name, packages[`node_modules/${name}`].version]),
  );

// The first DuckDB-WASM known to keep a database in OPFS. Not `latest` yet, so not in the lockfile.
const DUCKDB_2 = '1.33.1-dev136.0';

const LIBRARIES = ['ngx-duckkit', 'sql-editor', 'schema-tree', 'upload'];

const app = mkdtempSync(join(tmpdir(), 'ngx-duckkit-e2e-'));
const run = (command, cwd = app) =>
  execSync(command, { cwd, stdio: ['ignore', 'pipe', 'inherit'] }).toString();

function build(to) {
  run('npx ng build');
  const output = join(root, to);
  rmSync(output, { recursive: true, force: true });
  cpSync(join(app, 'dist/browser'), output, { recursive: true });
}

try {
  cpSync(join(root, 'e2e/app'), app, { recursive: true });
  const packed = Object.fromEntries(
    LIBRARIES.map((library) => {
      const [{ name, filename }] = JSON.parse(
        run(
          `npm pack --json --pack-destination "${app}"`,
          resolve(root, 'dist/libs', library),
        ),
      );
      return [name, `file:${filename}`];
    }),
  );

  const manifest = join(app, 'package.json');
  writeFileSync(
    manifest,
    JSON.stringify({
      ...JSON.parse(readFileSync(manifest, 'utf8')),
      dependencies: {
        ...versions([
          '@angular/common',
          '@angular/compiler',
          '@angular/core',
          '@angular/platform-browser',
          '@codemirror/autocomplete',
          '@codemirror/commands',
          '@codemirror/lang-sql',
          '@codemirror/language',
          '@codemirror/lint',
          '@codemirror/state',
          '@codemirror/view',
          '@duckdb/duckdb-wasm',
          '@lezer/highlight',
          '@ngrx/signals',
          '@tanstack/angular-query',
          'rxjs',
          'tailwind-merge',
          'tslib',
        ]),
        // Only this app uses it.
        '@tanstack/angular-table': '9.3.7',
        ...packed,
      },
      devDependencies: versions([
        '@angular/build',
        '@angular/cli',
        '@angular/compiler-cli',
        '@tailwindcss/postcss',
        'tailwindcss',
        'typescript',
      ]),
    }),
  );
  run('npm install --no-audit --no-fund');
  run('npx ng generate ngx-duckkit:copy sql-editor');
  build('dist/e2e');
  run(`npm install --no-audit --no-fund @duckdb/duckdb-wasm@${DUCKDB_2}`);
  build('dist/e2e-duckdb2');
} finally {
  rmSync(app, { recursive: true, force: true });
}
