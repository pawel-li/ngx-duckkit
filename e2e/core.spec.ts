import { Page, expect, test } from '@playwright/test';

// What the unit tests cannot check, as they run DuckDB's Node build: the real Web Worker, in a
// real browser, in an app that installed the packed library.

const field = (page: Page, name: string) => page.getByTestId(name);
const ducks = (page: Page) => page.getByRole('listitem');

test('starts DuckDB in a worker, and queries again when a signal changes', async ({
  page,
}) => {
  await page.goto('/');

  await expect(ducks(page)).toHaveText([
    'Teal 7.25',
    'Mallard 12.5',
    'Mandarin 30',
  ]);
  await expect(field(page, 'status')).toHaveText('ready');

  await page.getByLabel('Minimum price').fill('10');
  await expect(ducks(page)).toHaveText(['Mallard 12.5', 'Mandarin 30']);
  await expect(field(page, 'starts')).toHaveText('1');
});

test('starts again, init included, after the worker crashes', async ({
  page,
}) => {
  await page.goto('/');
  await expect(ducks(page)).toHaveCount(3);

  // An error nothing in the worker catches, as when DuckDB itself crashes.
  await page.workers()[0].evaluate(() => {
    setTimeout(() => {
      throw new Error('crash');
    });
  });
  await expect(field(page, 'status')).toHaveText('error');
  await expect(field(page, 'code')).toHaveText('worker-failed');

  await page.getByRole('button', { name: 'Reload' }).click();
  await expect(field(page, 'starts')).toHaveText('2');
  await expect(field(page, 'status')).toHaveText('ready');
  await expect(ducks(page)).toHaveCount(3);
  // The worker that crashed is gone, and its memory with it.
  expect(page.workers()).toHaveLength(1);
});

test('reports a worker script that does not load, and recovers once it does', async ({
  page,
}) => {
  const worker = '**/*.worker.js';
  await page.route(worker, (route) => route.fulfill({ status: 404 }));
  await page.goto('/');

  await expect(field(page, 'code')).toHaveText('start-failed');
  await expect(field(page, 'status')).toHaveText('error');

  await page.unroute(worker);
  await page.getByRole('button', { name: 'Reload' }).click();
  await expect(ducks(page)).toHaveCount(3);
});

test('rejects the query a worker crashes on, rather than wait for ever', async ({
  page,
}) => {
  await page.goto('/');
  await expect(ducks(page)).toHaveCount(3);

  await page.workers()[0].evaluate(() => {
    globalThis.onmessage = () => {
      throw new Error('crash');
    };
  });
  await page.getByLabel('Minimum price').fill('10');
  await expect(field(page, 'code')).toHaveText('worker-failed');

  await page.getByLabel('Minimum price').fill('20');
  await expect(ducks(page)).toHaveText(['Mandarin 30']);
  await expect(field(page, 'code')).toBeEmpty();
});

test('runs under the Content Security Policy that the docs give for self-hosted files', async ({
  page,
}) => {
  await page.route('/', async (route) =>
    route.fulfill({
      response: await route.fetch(),
      headers: {
        'content-type': 'text/html',
        'content-security-policy':
          "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'",
      },
    }),
  );
  await page.goto('/');

  await expect(ducks(page)).toHaveCount(3);
});

const loaded = ['Mallard brown Europe', 'Teal green Asia'];

test('loads tables from relative URLs, through DuckDB and through HttpClient', async ({
  page,
}) => {
  await page.goto('/?tables');

  await expect(ducks(page)).toHaveText(loaded);
});

test('names a table that does not load, and loads all again on the next query', async ({
  page,
}) => {
  const file = '**/data/origins.csv';
  await page.route(file, (route) => route.fulfill({ status: 503 }));
  await page.goto('/?tables');
  await expect(field(page, 'error')).toContainText(
    'The table "origins" did not load',
  );

  await page.unroute(file);
  await page.getByRole('button', { name: 'Reload' }).click();
  await expect(ducks(page)).toHaveText(loaded);
  await expect(field(page, 'error')).toBeEmpty();
});

test('refuses to keep data with a DuckDB that would lose it', async ({ page }, {
  project,
}) => {
  test.skip(project.name.endsWith('duckdb2'), 'DuckDB 2 keeps it');
  await page.goto('/?persistent');

  await expect(field(page, 'code')).toHaveText('storage-unsupported');
  await expect(field(page, 'status')).toHaveText('error');
  await expect(field(page, 'starts')).toHaveText('0');
});
