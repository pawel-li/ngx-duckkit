import { FileChooser, Page, expect, test } from '@playwright/test';
import { join } from 'node:path';
import { sqlEditor } from './editor';

// The component packages as an app installs them, together: real files, a real worker, real keys.

const parquet = join(__dirname, 'fixtures/parquet_ducks.parquet');
const csv = (name: string, text: string) => ({
  name,
  mimeType: 'text/csv',
  buffer: Buffer.from(text),
});

const rows = (page: Page) => page.getByTestId('rows');
const item = (page: Page, name: string) =>
  page.getByRole('treeitem').filter({ hasText: name });

async function pick(page: Page, files: Parameters<FileChooser['setFiles']>[0]) {
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Add files' }).click();
  await (await chooser).setFiles(files);
}

test.beforeEach(async ({ page }) => {
  await page.goto('/?components');
  await expect(page.getByText('No tables yet.')).toBeVisible();
});

test('goes from files, through the tree, to a query over them', async ({
  page,
}) => {
  const editor = sqlEditor(page);
  await pick(page, [
    csv('prices.csv', 'duck_id,price\n1,7.25\n2,30\n'),
    {
      name: 'more.json',
      mimeType: 'application/json',
      buffer: Buffer.from('[{"id": 3}, {"id": 4}]'),
    },
  ]);
  await expect(item(page, 'prices')).toContainText('2');
  await expect(item(page, 'more')).toContainText('2');
  await pick(page, parquet);
  await item(page, 'parquet_ducks').click();
  await expect(item(page, 'VARCHAR')).toContainText('name');

  await editor.type(
    'SELECT name, price FROM parquet_ducks JOIN prices ON id = duck_id ORDER BY price DESC',
  );
  await editor.runByButton();
  await expect(rows(page)).toHaveText(
    '[{"name":"Smew","price":30},{"name":"Teal","price":7.25}]',
  );
});

test('takes files dropped on it, and says which it cannot take', async ({
  page,
}) => {
  const files = await page.evaluateHandle(() => {
    const transfer = new DataTransfer();
    transfer.items.add(new File(['id\n1\n'], 'ducks.csv'));
    transfer.items.add(new File(['x'], 'photo.png'));
    transfer.items.add(new File(['x'.repeat(1001)], 'big.csv'));
    return transfer;
  });
  const zone = page.locator('[data-slot=dropzone]');
  await zone.dispatchEvent('dragenter', { dataTransfer: files });
  await expect(zone).toHaveAttribute('data-dragging');
  await zone.dispatchEvent('drop', { dataTransfer: files });

  await expect(zone).not.toHaveAttribute('data-dragging');
  await expect(item(page, 'ducks')).toBeVisible();
  await expect(page.getByText('photo.png: this kind')).toBeVisible();
  await expect(page.getByText('big.csv: this file is too large')).toBeVisible();
});

test('runs what is typed with the keyboard, then only the selection', async ({
  page,
}) => {
  const editor = sqlEditor(page);
  await editor.type("SELECT 'one' AS n; SELECT 'two' AS n");
  await editor.runByKey();
  await expect(rows(page)).toHaveText('[{"n":"two"}]');

  await page.keyboard.press('Home');
  for (let i = 0; i < "SELECT 'one' AS n".length; i++) {
    await page.keyboard.press('Shift+ArrowRight');
  }
  await editor.runByKey();
  await expect(rows(page)).toHaveText('[{"n":"one"}]');
});

test('marks an error in the text, and clears it once the query works', async ({
  page,
}) => {
  const editor = sqlEditor(page);
  await editor.type('SELECT nope FROM range(3)');
  await editor.runByKey();
  await expect(page.getByRole('alert')).toContainText('"nope" not found');
  await expect(page.locator('.cm-lintRange-error')).toHaveText('nope');

  await editor.type('SELECT * FROM range(9)');
  await editor.runByKey();
  await expect(page.getByRole('alert')).toBeHidden();
  await expect(page.locator('.cm-lintRange-error')).toHaveCount(0);
  await expect(rows(page)).toHaveText('[{"range":0},{"range":1},{"range":2}]');
  await expect(page.getByTestId('limited')).toHaveText('true');
});

test('stops a query that would run for hours, to run the next', async ({
  page,
}) => {
  const editor = sqlEditor(page);
  const running = page.getByRole('button', { name: 'Running…' });
  // Twice, as what is left of the first must not stop the second or the short ones.
  for (const answer of ['one', 'two']) {
    await editor.type('SELECT sum(sqrt(i)) FROM range(9000000000000) r(i)');
    await editor.runByButton();
    await expect(running).toBeVisible();
    // Long enough that DuckDB runs it.
    await page.waitForTimeout(1000);
    await page.getByRole('button', { name: 'Cancel' }).click();
    await expect(running).toBeHidden();
    await expect(rows(page)).toBeEmpty();

    await editor.type(`SELECT '${answer}' AS n`);
    await editor.runByButton();
    await expect(rows(page)).toHaveText(`[{"n":"${answer}"}]`);
  }
});

test('shows a table made in the editor, and suggests its columns', async ({
  page,
}) => {
  const editor = sqlEditor(page);
  await editor.type('CREATE TABLE ponds (depth INTEGER)');
  await editor.runByKey();
  await expect(item(page, 'ponds')).toBeVisible();

  await editor.type('FROM ponds WHERE ponds.');
  await page.keyboard.press('Control+Space');
  const list = page.locator('.cm-tooltip-autocomplete > ul');
  await expect(list).toContainText('depth');
  const font = (it: Element) => getComputedStyle(it).fontFamily;
  expect(await list.evaluate(font)).toBe(await editor.content.evaluate(font));
  // CodeMirror ignores Enter for 75 ms, so that a list that just opened does not take it.
  await page.waitForTimeout(150);
  await page.keyboard.press('Enter');
  await expect(editor.content).toContainText('ponds.depth');
});

test('moves through the tree with the keyboard', async ({ page }) => {
  await pick(page, csv('ducks.csv', 'id,name\n1,Teal\n'));
  await expect(item(page, 'ducks')).toBeVisible();

  await page.getByRole('searchbox').focus();
  await page.keyboard.press('Tab');
  await expect(item(page, 'memory')).toBeFocused();
  await page.keyboard.press('End');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await expect(page.locator('[role=treeitem]:focus')).toContainText('id');
});

test('goes on after the worker crashes', async ({ page }) => {
  const editor = sqlEditor(page);
  await editor.type('SELECT 1 AS n');
  await editor.runByButton();
  await expect(rows(page)).toHaveText('[{"n":1}]');

  await page.workers()[0].evaluate(() => {
    setTimeout(() => {
      throw new Error('crash');
    });
  });
  await editor.type('SELECT 2 AS n');
  await expect(async () => {
    await editor.runByButton();
    await expect(rows(page)).toHaveText('[{"n":2}]', { timeout: 2000 });
  }).toPass();
});

test('has its styles: Tailwind finds the classes in the packages', async ({
  page,
}) => {
  await expect(page.getByRole('button', { name: 'Run' })).not.toHaveCSS(
    'background-color',
    'rgba(0, 0, 0, 0)',
  );
  await expect(page.locator('[data-slot=dropzone]')).toHaveCSS(
    'border-style',
    'dashed',
  );
});

for (const [moment, sent] of [
  ['takes the file', 'REGISTER_FILE_HANDLE'],
  ['makes the table', 'CREATE TABLE'],
]) {
  test(`fails an import, and takes the next, when the worker crashes as it ${moment}`, async ({
    page,
  }) => {
    // WebKit may tell of the worker a moment after the page has used it.
    await expect.poll(() => page.workers().length).toBeGreaterThan(0);
    await page.workers()[0].evaluate((sent) => {
      const handle = globalThis.onmessage as (event: MessageEvent) => void;
      globalThis.onmessage = (event: MessageEvent) => {
        const { type, data } = event.data;
        if (
          [type, ...[data].flat()].some((part) => String(part).includes(sent))
        )
          throw new Error('crash');
        handle(event);
      };
    }, sent);

    const file = (name: string) => ({
      name,
      mimeType: 'text/csv',
      buffer: Buffer.from('id\n1\n'),
    });
    await pick(page, [file('first.csv'), file('second.csv')]);
    const entry = (name: string) =>
      page.getByRole('listitem').filter({ hasText: name });
    await expect(entry('first')).toContainText('Failed');
    await expect(entry('second')).toContainText('1 row', { timeout: 20_000 });
  });
}

test('goes on with the app while a long query runs in the editor', async ({
  page,
}) => {
  await sqlEditor(page).type(
    'SELECT count(*) AS n FROM range(60000000) t(i) WHERE sin(i) * cos(i) > 0.4',
  );
  await sqlEditor(page).runByButton();
  const running = page.getByRole('button', { name: 'Running…' });
  await expect(running).toBeVisible();

  await pick(page, csv('ducks.csv', 'id,name\n1,Teal\n'));
  await expect(item(page, 'ducks')).toBeVisible();
  await expect(running).toBeVisible();
});
