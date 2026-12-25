import { Page, expect, test as base } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { AddressInfo } from 'node:net';

// An app from `ng generate application` that `ng add ngx-duckkit --self-host` has set up, and
// DuckDB.toFile() in it, which needs the extensions for Parquet and JSON.

interface Fresh {
  page: Page;
  /** What the app's own server was asked for. */
  served: string[];
}

const test = base.extend<{ fresh: Fresh }>({
  fresh: async ({ page, baseURL }, use) => {
    const served: string[] = [];
    const server = createServer(async ({ url = '/' }, response) => {
      served.push(url);
      const file = await fetch(new URL(url, baseURL));
      response.writeHead(file.status, {
        'content-type': file.headers.get('content-type') ?? '',
        // Also for the worker, which goes by the policy that its script came with. So a file
        // that comes from anywhere else fails.
        'content-security-policy':
          "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'",
      });
      response.end(Buffer.from(await file.arrayBuffer()));
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    const { port } = server.address() as AddressInfo;
    await page.goto(`http://127.0.0.1:${port}/fresh/`);
    await use({ page, served });
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
  },
});

test('writes and reads each format with nothing from another server', async ({
  fresh: { page, served },
}) => {
  await expect(page.getByTestId('read')).toHaveText(
    'csv: 7 Żuraw, json: 7 Żuraw, parquet: 7 Żuraw',
    { timeout: 30_000 },
  );
  for (const name of ['json', 'parquet']) {
    const file = new RegExp(
      `^/fresh/duckdb/extensions/v[\\d.]+/wasm_eh/${name}\\.duckdb_extension\\.wasm$`,
    );
    expect(served).toContainEqual(expect.stringMatching(file));
  }
});

test('lets people save the rows of a query', async ({ fresh: { page } }) => {
  await expect(page.getByTestId('read')).toContainText('parquet', {
    timeout: 30_000,
  });
  const downloading = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Save' }).click();
  const download = await downloading;

  expect(download.suggestedFilename()).toBe('ducks.csv');
  expect(readFileSync(await download.path(), 'utf8')).toBe('n,name\n7,Żuraw\n');
});
