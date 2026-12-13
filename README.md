# ngx-duckkit

Angular utilities built on the Resource API.

[![CI](https://github.com/pawel-li/ngx-duckkit/actions/workflows/ci.yml/badge.svg)](https://github.com/pawel-li/ngx-duckkit/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/ngx-duckkit)](https://www.npmjs.com/package/ngx-duckkit)

> **Work in progress.** `sqlResource()` is a placeholder that only logs to the console for now, and the API will change before 1.0.

**Docs and demo:** https://pawel-li.github.io/ngx-duckkit/

## Installation

```bash
npm install ngx-duckkit
```

Requires Angular 22.

## Usage

```ts
import { sqlResource } from 'ngx-duckkit';

sqlResource(); // placeholder: logs "[ngx-duckkit] sqlResource() called"
```

## Development

This repository is an [Nx](https://nx.dev) workspace:

| Path               | Contents                                                                       |
| ------------------ | ------------------------------------------------------------------------------ |
| `libs/ngx-duckkit` | The library, the only thing published to npm (its `README.md` is the npm page) |
| `apps/docs`        | Docs and demo app, deployed to GitHub Pages                                    |

The docs app imports `ngx-duckkit` straight from `libs/ngx-duckkit/src` (path alias in `tsconfig.base.json`), so library changes show up without rebuilding it.

```bash
npm ci
npm start          # docs app on http://localhost:4200
npm test           # unit tests (Vitest)
npm run lint
npm run build      # library → dist/libs/ngx-duckkit
```

## Releasing

Releases use [Nx Release](https://nx.dev/features/manage-releases), and each release is tagged `vX.Y.Z`. The next version comes from [Conventional Commits](https://www.conventionalcommits.org). While the version is `0.x`, `feat:` and `fix:` bump the patch number and breaking changes bump the minor; from 1.0 on, normal semver applies.

```bash
npm run release              # build, bump the version, update CHANGELOG.md, commit and tag
git push --follow-tags       # the tag triggers the Publish workflow, which publishes to npm
```

Add `-- --dry-run` to preview a release without changing anything.

### CI/CD

| Workflow      | Runs on                         | What it does                                                      |
| ------------- | ------------------------------- | ----------------------------------------------------------------- |
| `ci.yml`      | pull requests, pushes to `main` | Lints, tests and builds every project                             |
| `publish.yml` | `v*` tags                       | Builds the library and publishes it to npm via trusted publishing |
| `docs.yml`    | pushes to `main`                | Builds the docs app and deploys it to GitHub Pages                |

### One-time setup

1. **GitHub Pages:** in the repository settings, open **Pages** and set **Source** to **GitHub Actions**.
2. **First npm release:** npm only lets you set up trusted publishing for a package that already exists, so publish the first version from your machine:

   ```bash
   npm login
   npm run release -- 0.1.0 --first-release
   npx nx release publish --first-release
   git push --follow-tags
   ```

3. **Trusted publishing:** on npmjs.com, open the package's **Settings**, add a trusted publisher for GitHub Actions (repository `pawel-li/ngx-duckkit`, workflow `publish.yml`) and allow `npm publish`. Or use the CLI (npm 11.15+):

   ```bash
   npm trust github ngx-duckkit --file publish.yml --repo pawel-li/ngx-duckkit --allow-publish
   ```

After that, every release is `npm run release` followed by `git push --follow-tags`.

## License

[MIT](LICENSE)
