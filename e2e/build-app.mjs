// Builds e2e/app the way a user's app is built: outside this workspace, with the packed library
// from dist/libs/ngx-duckkit. A file missing from the package, a wrong `exports` entry or a peer
// dependency range that does not fit fails here. The built app goes to dist/e2e.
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

const app = mkdtempSync(join(tmpdir(), 'ngx-duckkit-e2e-'));
const run = (command, cwd = app) =>
  execSync(command, { cwd, stdio: ['ignore', 'pipe', 'inherit'] }).toString();

try {
  cpSync(join(root, 'e2e/app'), app, { recursive: true });
  const [{ filename }] = JSON.parse(
    run(
      `npm pack --json --pack-destination "${app}"`,
      resolve(root, 'dist/libs/ngx-duckkit'),
    ),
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
          '@duckdb/duckdb-wasm',
          'rxjs',
          'tslib',
        ]),
        'ngx-duckkit': `file:${filename}`,
      },
      devDependencies: versions([
        '@angular/build',
        '@angular/cli',
        '@angular/compiler-cli',
        'typescript',
      ]),
    }),
  );
  run('npm install --no-audit --no-fund');
  run('npx ng build');

  const output = join(root, 'dist/e2e');
  rmSync(output, { recursive: true, force: true });
  cpSync(join(app, 'dist/browser'), output, { recursive: true });
} finally {
  rmSync(app, { recursive: true, force: true });
}
