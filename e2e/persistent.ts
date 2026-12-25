import {
  BrowserContext,
  FileChooser,
  Page,
  test as base,
  expect,
} from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// The page with a database in OPFS, for the specs that use it.

export interface Browser {
  readonly page: Page;
  context: BrowserContext;
  /** Quits the browser and starts it again, with the profile it had. */
  restart(): Promise<Page>;
}

// Playwright's own contexts are private windows, which some browsers give no OPFS.
export const test = base.extend<{ browserOnDisk: Browser; url: string }>({
  // A file for each test: in Playwright's WebKit, all profiles share one OPFS.
  url: async ({ browserName }, use, { testId, retry }) => {
    await use(
      `/?persistent&file=${browserName}-${testId}-${retry}-${Date.now()}.db`,
    );
  },
  browserOnDisk: async (
    { playwright, browserName, baseURL },
    use,
    testInfo,
  ) => {
    const profile = mkdtempSync(join(tmpdir(), 'ngx-duckkit-opfs-'));
    const errors: string[] = [];
    const launch = async () => {
      const context = await playwright[browserName].launchPersistentContext(
        profile,
        { baseURL },
      );
      context.on('weberror', (it) => errors.push(String(it.error())));
      return { context, page: context.pages()[0] ?? (await context.newPage()) };
    };
    const browser: Browser = {
      ...(await launch()),
      restart: async () => {
        await browser.context.close();
        const next = await launch();
        browser.context = next.context;
        return next.page;
      },
    };
    await use(browser);
    // Such as that of a write, which the page does not show.
    if (testInfo.status !== testInfo.expectedStatus && errors.length > 0)
      await testInfo.attach('errors on the pages', {
        body: errors.join('\n'),
        contentType: 'text/plain',
      });
    await browser.context.close();
    rmSync(profile, { recursive: true, force: true });
  },
});

export const field = (page: Page, name: string) => page.getByTestId(name);
export const store = (page: Page) =>
  page.getByRole('list', { name: 'Store' }).getByRole('listitem');
export const table = (page: Page) => page.locator('tbody tr');
export const item = (page: Page, name: string) =>
  page.getByRole('treeitem').filter({ hasText: name });

export async function open(page: Page, url: string) {
  await page.goto(url);
  await ready(page);
}

export async function ready(page: Page) {
  await expect(field(page, 'status')).toHaveText(/ready|error/, {
    timeout: 45_000,
  });
  await expect(field(page, 'error')).toBeEmpty();
  await expect(field(page, 'code')).toBeEmpty();
}

export async function reload(page: Page) {
  await page.reload();
  await ready(page);
}

/** Runs SQL on the app's connection. Dates and the like come back as DuckDB's text. */
export const run = (page: Page, text: string) =>
  page.evaluate(
    (text) =>
      (globalThis as unknown as { run(text: string): Promise<unknown[]> }).run(
        text,
      ),
    text,
  );

export async function add(page: Page, name: string, price: number) {
  await page.getByLabel('Name', { exact: true }).fill(name);
  await page.getByLabel('Price', { exact: true }).fill(String(price));
  // Not with the mouse: a row from another tab moves the button, and the click lands next to it.
  await page.getByRole('button', { name: 'Add', exact: true }).press('Enter');
  await expect(store(page).filter({ hasText: name })).toBeVisible();
}

export async function pick(
  page: Page,
  files: Parameters<FileChooser['setFiles']>[0],
) {
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Add files' }).click();
  await (await chooser).setFiles(files);
}

export const csv = (name: string, text: string) => ({
  name,
  mimeType: 'text/csv',
  buffer: Buffer.from(text),
});

export const parquet = join(__dirname, 'fixtures/parquet_ducks.parquet');
