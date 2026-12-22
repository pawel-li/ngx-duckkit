import AxeBuilder from '@axe-core/playwright';
import { Page, expect, test } from '@playwright/test';
import { sqlEditor } from './editor';

// The workbench demo, built from apps/workbench.

test.use({ baseURL: 'http://127.0.0.1:4401' });

const status = (page: Page) => page.getByRole('status');
const item = (page: Page, name: string) =>
  page.getByRole('treeitem').filter({ hasText: name });
const queries = (page: Page) => page.getByRole('group', { name: 'Queries' });

async function open(page: Page, look = 'light') {
  await page.goto(`/?look=${look}`);
  await expect(item(page, 'ducks')).toBeVisible({ timeout: 20_000 });
}

test('runs the query it starts with', async ({ page }) => {
  await open(page);
  await sqlEditor(page).runByButton();
  await expect(status(page)).toHaveText('5 rows');
  await expect(page.getByRole('cell', { name: 'Mandarin' })).toBeVisible();
});

test('queries a table from the tree in a new tab, within the limit', async ({
  page,
}) => {
  await open(page);
  await item(page, 'sales').click();
  await page.getByRole('button', { name: 'Query sales' }).click();
  await expect(status(page)).toHaveText('First 100 rows');
  await expect(sqlEditor(page).content).toContainText('SELECT * FROM sales;');

  await page.getByLabel('Show at most').selectOption('10000');
  await expect(status(page)).toHaveText(/^\s*5\D?000 rows/);
});

test('keeps the text of each tab, and closes them', async ({ page }) => {
  await open(page);
  const editor = sqlEditor(page);
  await page.getByRole('button', { name: 'New query' }).click();
  await editor.type('SELECT 2 AS two');
  await queries(page)
    .getByRole('button', { name: 'Query 1', exact: true })
    .click();
  await expect(editor.content).toContainText('GROUP BY ALL');
  await queries(page)
    .getByRole('button', { name: 'Query 2', exact: true })
    .click();
  await expect(editor.content).toHaveText('SELECT 2 AS two');

  await page.getByRole('button', { name: 'Close Query 2' }).click();
  await expect(editor.content).toContainText('GROUP BY ALL');
  await expect(page.getByRole('button', { name: /^Close/ })).toHaveCount(0);
});

test('drops a table only after a yes', async ({ page }) => {
  await open(page);
  await item(page, 'ducks').click();
  page.once('dialog', (dialog) => dialog.dismiss());
  await page.getByRole('button', { name: 'Drop ducks' }).click();
  await expect(item(page, 'ducks')).toBeVisible();

  page.once('dialog', (dialog) => dialog.accept());
  await page.getByRole('button', { name: 'Drop ducks' }).click();
  await expect(item(page, 'ducks')).toHaveCount(0);
});

test('puts a name in the query on a double click', async ({ page }) => {
  await open(page);
  await sqlEditor(page).type('SELECT * FROM ');
  await item(page, 'sales').dblclick();
  await expect(sqlEditor(page).content).toHaveText('SELECT * FROM "sales"');
});

for (const look of ['light', 'dark', 'terminal', 'paper', 'brutal']) {
  test(`has no accessibility problems axe can find: ${look}`, async ({
    page,
  }) => {
    await open(page, look);
    await item(page, 'ducks').click();
    await sqlEditor(page).type('SELECT nope FROM ducks -- "x" 1');
    await sqlEditor(page).runByButton();
    await expect(page.getByRole('alert')).toBeVisible();
    const { violations } = await new AxeBuilder({ page }).analyze();
    expect(
      violations.map(({ id, nodes }) => [id, nodes.map((n) => n.html)]),
    ).toEqual([]);
  });
}

test('fits a phone', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await open(page);
  await sqlEditor(page).runByButton();
  await expect(status(page)).toBeInViewport();
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - innerWidth,
  );
  expect(overflow).toBe(0);
});
