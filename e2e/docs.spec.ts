import { Page, expect as baseExpect, test } from '@playwright/test';

// The first query waits for DuckDB's download.
const expect = baseExpect.configure({ timeout: 30_000 });

const DOCS = 'http://localhost:4402/ngx-duckkit';

/** Opens a docs page, and gives the live example on it. */
async function example(page: Page, path: string) {
  await page.goto(`${DOCS}/${path}`);
  const region = page.getByRole('region', { name: 'Live example' });
  await region.scrollIntoViewIfNeeded();
  await expect(region.getByText('Loading the example')).toBeHidden();
  return region;
}

// One test, so that each browser downloads DuckDB from jsDelivr once. No other test does.
test('every live example in the docs works', async ({ page }) => {
  test.setTimeout(180_000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));

  await test.step('revenue by region', async () => {
    const live = await example(page, 'examples/revenue-by-region');
    await expect(live.getByRole('listitem')).toHaveCount(3);
    const all = await live.getByText(/orders match/).textContent();
    await live.getByRole('slider').fill('500');
    await expect(live.getByText(/orders match/)).not.toHaveText(all ?? '');
  });

  await test.step('order search', async () => {
    const live = await example(page, 'examples/order-search');
    await live.getByRole('searchbox').fill('boots');
    await expect(live.getByRole('listitem')).toHaveText(
      Array(5).fill(/Duck boots, \$[\d.]+, \w{3} \d+, 2026/),
    );
    const first = await live.getByRole('listitem').first().textContent();
    await live.getByRole('button', { name: 'Next' }).click();
    await expect(live.getByRole('listitem').first()).not.toHaveText(
      first ?? '',
    );
    await live.getByRole('button', { name: 'Previous' }).click();
    await expect(live.getByRole('listitem').first()).toHaveText(first ?? '');
    await live.getByRole('searchbox').fill('no such product');
    await expect(live.getByText('No orders')).toBeVisible();
  });

  await test.step('csv viewer', async () => {
    const live = await example(page, 'examples/csv-viewer');
    const open = (csv: string) =>
      live.getByLabel('CSV file').setInputFiles({
        name: 'any.csv',
        mimeType: 'text/csv',
        buffer: Buffer.from(csv),
      });
    await open('duck,price\nTeal,7.25\nMallard,12.5');
    await expect(live.getByRole('row')).toHaveText([
      /duck\s*price/,
      /Teal\s*7.25/,
      /Mallard\s*12.5/,
    ]);
    await open('city,people\nGdańsk,486000');
    await expect(live.getByRole('row')).toHaveText([
      /city\s*people/,
      /Gdańsk\s*486000/,
    ]);
  });

  await test.step('notes', async () => {
    const live = await example(page, 'examples/notes');
    await expect(live.getByText('No notes yet')).toBeVisible();
    for (const note of ["it's a duck", 'second']) {
      await live.getByLabel('New note').fill(note);
      await live.getByRole('button', { name: 'Add' }).click();
      await expect(live.getByText(note)).toBeVisible();
    }
    await expect(live.getByRole('listitem')).toHaveText([
      "it's a duck",
      'second',
    ]);
  });

  await test.step('sql editor', async () => {
    const live = await example(page, 'examples/sql-editor');
    const run = async (text?: string) => {
      if (text) await live.getByLabel('SQL').fill(text);
      await live.getByRole('button', { name: 'Run' }).click();
    };
    await run();
    await expect(live.getByText('Did you mean product?')).toBeVisible();
    await run('SELECT product FROM orders ORDER BY id LIMIT 1');
    await expect(live.getByText(/"product": "/)).toBeVisible();
    // DuckDB runs this one, but its result cannot be read.
    await run('SELECT INTERVAL 1 DAY AS wait');
    await expect(live.getByText(/holds INTERVAL values/)).toBeVisible();
  });

  await test.step('ngrx store with zod', async () => {
    const live = await example(page, 'examples/ngrx-zod');
    await expect(live.getByRole('listitem')).toHaveText(
      Array(5).fill(/EMEA, \w{3} \d+, 2026: \$[\d.]+/),
    );
    await live.getByLabel('Region').selectOption('APAC');
    await expect(live.getByRole('listitem')).toHaveText(
      Array(5).fill(/APAC, /),
    );
    await live.getByRole('checkbox').check();
    await expect(live.getByText(/Row 0[^]*at amount/)).toBeVisible();
    await live.getByRole('checkbox').uncheck();
    await expect(live.getByRole('listitem')).toHaveCount(5);
  });

  await test.step('ngrx store', async () => {
    const live = await example(page, 'guide/ngrx');
    await live.getByLabel('Region').selectOption('EMEA');
    await expect(live.getByRole('row')).toContainText(['Region', 'EMEA']);
    await live.getByRole('searchbox').fill('no such product');
    await expect(
      live.getByText('No orders match these filters.'),
    ).toBeVisible();
  });

  await test.step('tanstack query', async () => {
    const live = await example(page, 'guide/tanstack-query');
    await live.getByRole('button', { name: 'APAC' }).click();
    await expect(live.getByText(/APAC rows fetched from DuckDB/)).toBeVisible();
    await expect(live.getByRole('row').nth(1)).toContainText('APAC');
  });

  await test.step('live demo', async () => {
    await example(page, 'demo/');
    const workbench = page.frameLocator('iframe[title="SQL workbench"]');
    await expect(
      workbench.getByRole('treeitem').filter({ hasText: 'ducks' }),
    ).toBeVisible();
  });

  expect(errors).toEqual([]);
});
