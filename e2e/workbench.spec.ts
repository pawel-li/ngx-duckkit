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

test('queries a table whose name is a word of SQL', async ({ page }) => {
  await open(page);
  await sqlEditor(page).type('CREATE TABLE "order" AS SELECT 1 AS id');
  await sqlEditor(page).runByButton();
  await item(page, 'order').click();
  await page.getByRole('button', { name: 'Query order' }).click();
  await expect(sqlEditor(page).content).toContainText('SELECT * FROM "order";');
  await expect(status(page)).toHaveText('1 row');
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

test('queries a table from the tree after USE', async ({ page }) => {
  await open(page);
  await sqlEditor(page).type("ATTACH ':memory:' AS other; USE other");
  await sqlEditor(page).runByButton();
  await item(page, 'ducks').click();
  await page.getByRole('button', { name: 'Query ducks' }).click();
  await expect(page.getByRole('cell', { name: 'Mandarin' })).toBeVisible();
});

test('says why a table cannot be dropped', async ({ page }) => {
  await open(page);
  await sqlEditor(page).type(
    'CREATE TABLE ponds (id INT PRIMARY KEY); CREATE TABLE nests (pond INT REFERENCES ponds (id))',
  );
  await sqlEditor(page).runByButton();
  await item(page, 'ponds').click();
  const messages: string[] = [];
  page.on('dialog', (dialog) => {
    messages.push(dialog.message());
    return dialog.accept();
  });
  await page.getByRole('button', { name: 'Drop ponds' }).click();
  await expect.poll(() => messages[1]).toContain('Could not drop the table');
});

test('shows an error only with the query it is about', async ({ page }) => {
  await open(page);
  await sqlEditor(page).type('SELECT nope');
  await sqlEditor(page).runByButton();
  const alert = page.getByRole('alert');
  await expect(alert).toContainText('nope');
  await page.getByRole('button', { name: 'New query' }).click();
  await expect(alert).toBeHidden();
  await queries(page)
    .getByRole('button', { name: 'Query 1', exact: true })
    .click();
  await expect(alert).toContainText('nope');
});

test('shows dates and times as such, in UTC', async ({ page }) => {
  await open(page);
  const editor = sqlEditor(page);
  await editor.type(
    `SELECT DATE '1969-07-20' AS d, DATE '12026-01-31' AS far, DATE '0044-03-15 (BC)' AS old, TIMESTAMP '1969-07-20 20:17:40.123' AS ts, TIMESTAMP '2026-01-31 00:00:00' AS midnight, TIMESTAMPTZ '2026-01-31 01:00:00+01' AS tz, TIME '03:04:05.000006' AS t, NULL::DATE AS nothing`,
  );
  await editor.runByButton();
  await expect(status(page)).toHaveText('1 row');
  await expect(page.getByRole('cell')).toHaveText([
    '1',
    '1969-07-20',
    '12026-01-31',
    '0044-03-15 (BC)',
    '1969-07-20 20:17:40.123',
    '2026-01-31 00:00:00',
    '2026-01-31 00:00:00+00',
    '03:04:05.000006',
    'NULL',
  ]);
});

test('shows the columns of an empty result', async ({ page }) => {
  await open(page);
  await sqlEditor(page).type('SELECT id, sold_on FROM sales WHERE id < 0');
  await sqlEditor(page).runByButton();
  await expect(status(page)).toHaveText('0 rows');
  await expect(page.getByRole('columnheader')).toHaveText([
    'Row',
    'id',
    'sold_on',
  ]);
  await expect(page.getByText('No rows.')).toBeVisible();
});

test('puts a name in the query on a double click', async ({ page }) => {
  await open(page);
  await sqlEditor(page).type('SELECT * FROM ');
  await item(page, 'sales').dblclick();
  await expect(sqlEditor(page).content).toHaveText('SELECT * FROM "sales"');
});

test('rolls back a transaction that the text leaves open', async ({ page }) => {
  await open(page);
  const editor = sqlEditor(page);
  await editor.type('BEGIN; DELETE FROM ducks');
  await editor.runByButton();
  await expect(page.getByRole('alert')).toContainText('no COMMIT');

  await editor.type('SELECT count(*) > 0 AS safe FROM ducks');
  await editor.runByButton();
  await expect(page.getByRole('cell', { name: 'true' })).toBeVisible();
});

test('cancels a query that would run for hours', async ({ page }) => {
  await open(page);
  const editor = sqlEditor(page);
  const cancel = page.getByRole('button', { name: 'Cancel' });
  await expect(cancel).toBeHidden();
  await editor.type(
    'SELECT sum(sqrt(a.i * b.i)) AS s FROM range(3000000) a(i), range(3000000) b(i)',
  );
  await editor.runByButton();
  await expect(page.getByRole('button', { name: 'Running…' })).toBeDisabled();
  // Long enough that DuckDB runs it.
  await page.waitForTimeout(1000);
  await cancel.click();
  await expect(cancel).toBeHidden();
  await expect(page.getByRole('alert')).toBeHidden();

  // On the same connection, which would wait for the first query to end.
  await editor.type("SELECT 'prompt' AS answer");
  await editor.runByButton();
  await expect(page.getByRole('cell', { name: 'prompt' })).toBeVisible();
});

test('shows what the new database has after the worker crashes', async ({
  page,
}) => {
  await open(page);
  const editor = sqlEditor(page);
  await editor.type('CREATE TABLE extra AS SELECT 1 AS n');
  await editor.runByButton();
  await expect(item(page, 'extra')).toBeVisible();

  await page.workers()[0].evaluate(() => {
    setTimeout(() => {
      throw new Error('crash');
    });
  });
  await editor.type('SELECT 2 AS two');
  await expect(async () => {
    await editor.runByButton();
    await expect(page.getByRole('cell', { name: '2' })).toBeVisible({
      timeout: 2000,
    });
  }).toPass();
  await expect(item(page, 'extra')).toHaveCount(0);
  await expect(item(page, 'ducks')).toBeVisible();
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
