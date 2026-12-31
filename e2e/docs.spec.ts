import AxeBuilder from '@axe-core/playwright';
import {
  BrowserContext,
  FileChooser,
  Locator,
  Page,
  expect as baseExpect,
  test,
} from '@playwright/test';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

// Runs every example in the docs, and uses it as a reader would. The list of examples comes from
// the pages themselves, so a new one is tested without a change here.

const SITE = 'http://localhost:4402/ngx-duckkit';
const DOCS = join(__dirname, '../docs');

// The first query waits for DuckDB's download.
const expect = baseExpect.configure({ timeout: 30_000 });

const PAGES = [
  // The theme puts this one next to the title.
  { path: '', examples: ['home/revenue'] },
  ...readdirSync(DOCS, { recursive: true, encoding: 'utf8' })
    .filter((file) => file.endsWith('.md') && !file.startsWith('.vitepress'))
    .map((file) => ({
      path: file.replace(/(index)?\.md$/, ''),
      examples: Array.from(
        readFileSync(join(DOCS, file), 'utf8').matchAll(
          /^<Example .*?\bname="([^"]+)"/gm,
        ),
        ([, name]) => name,
      ),
    }))
    .filter(({ examples }) => examples.length > 0),
];

const items = (live: Locator) => live.getByRole('listitem');
const rows = (live: Locator) => live.getByRole('row');
const alert = (live: Locator) => live.getByRole('alert');
const choose = (live: Locator, option: string) =>
  live.getByRole('combobox').selectOption(option);
const press = (live: Locator, name: string) =>
  live.getByRole('button', { name, exact: true }).click();

/** Opens the running version in the card of an example. */
async function openLive(card: Locator): Promise<Locator> {
  const tab = card.getByRole('tab', { name: 'Live' });
  // A click does nothing before the scripts of a page that just loaded have run.
  await expect(async () => {
    await tab.click();
    await expect(tab).toHaveAttribute('aria-selected', 'true', {
      timeout: 500,
    });
  }).toPass();
  return card.getByRole('tabpanel', { name: 'Live' });
}

/** What `act` does must change the text of an element. */
async function changes(element: Locator, act: () => Promise<unknown>) {
  const before = (await element.textContent()) ?? '';
  await act();
  await expect(element).not.toHaveText(before);
}

async function pick(
  live: Locator,
  button: string,
  ...files: { name: string; text: string }[]
) {
  const chooser = live.page().waitForEvent('filechooser');
  await press(live, button);
  await (await chooser).setFiles(asFiles(files));
}

const asFiles = (
  files: { name: string; text: string }[],
): Parameters<FileChooser['setFiles']>[0] =>
  files.map(({ name, text }) => ({
    name,
    mimeType: 'text/csv',
    buffer: Buffer.from(text),
  }));

/** Replaces a table with a newer copy, which gives the rows on the page a new time. */
async function loadsAgain(live: Locator) {
  const rows = live.getByText(/12 orders, read at/);
  const before = (await rows.textContent()) ?? '';
  // The time has seconds.
  await expect(async () => {
    await press(live, 'Load again');
    await expect(rows).not.toHaveText(before, { timeout: 1000 });
  }).toPass();
}

/** What to do with an example, and what it shows then. One without a check only has to run. */
const CHECKS: Record<string, (live: Locator) => Promise<void>> = {
  'home/revenue': async (live) => {
    await expect(items(live)).toHaveText([/APAC/, /Americas/, /EMEA \$\d/]);
    await changes(live.getByRole('list'), () =>
      live.getByRole('slider').fill('490'),
    );
  },

  'getting-started/orders': async (live) => {
    await expect(items(live).first()).toHaveText('Rubber duck 50 500');
    await live.getByRole('slider').fill('990');
    await expect(items(live)).toHaveText([
      'Rubber duck 99 990',
      'Rubber duck 100 1000',
    ]);
  },

  'guide/load-tables': (live) =>
    expect(items(live)).toHaveText([/, \w+ \$/, /, \w+ \$/, /, \w+ \$/]),
  'guide/european-file': async (live) => {
    await expect(live.getByRole('row').nth(1)).toHaveText(
      /Łódź\s*1234\.50\s*2025-12-31/,
    );
    await expect(live.getByText('Rows left out: 1')).toBeVisible();
    await expect(items(live)).toHaveText([/^Line 4: .*"brak"/]);
  },
  'guide/load-function': (live) => expect(items(live)).toHaveCount(5),
  'guide/http-progress': async (live) => {
    await expect(items(live)).toHaveCount(5);
    await expect(live.getByText(/\d+ bytes/)).toBeVisible();
  },
  'guide/load-sql': (live) =>
    expect(items(live).first()).toHaveText(/\w+ \w+ \$\d/),
  'guide/newer-data': (live) => loadsAgain(live),
  'guide/changed-rows': async (live) => {
    await expect(items(live)).toHaveText([
      'Rubber duck 40',
      'Duck call 12',
      'Bread crumbs 7',
    ]);
    await press(live, 'Get the changes');
    await expect(items(live)).toHaveText([
      'Rubber duck 38',
      'Duck call 12',
      'Duck pond 3',
    ]);
  },

  'guide/kept-notes': async (live) => {
    const page = live.page();
    if (await noStorage(live, live.getByText('No notes yet'))) return;
    await live.getByLabel('New note').fill("it's a duck");
    await press(live, 'Add');
    await expect(items(live)).toHaveText(["it's a duck"]);
    await page.reload();
    await openLive(page.getByRole('group', { name: 'Example kept-notes.ts' }));
    await expect(items(live)).toHaveText(["it's a duck"]);
  },
  // It comes after the notes, which have the file open.
  'guide/second-tab': async (live) => {
    const inUse = alert(live).filter({ hasText: 'open somewhere else' });
    if (await noStorage(live, inUse)) return;
    await press(live, 'Try again');
    await expect(inUse).toBeVisible();
  },

  'guide/shared-notes': async (live) => {
    if (await noStorage(live, live.getByText('No notes yet'))) return;
    const write = async (tab: Locator, note: string) => {
      await tab.getByRole('textbox').fill(note);
      await press(tab, 'Add');
    };
    await write(live, 'from the first tab');
    const second = await live.page().context().newPage();
    await second.goto(live.page().url());
    const there = await openLive(
      second.getByRole('group', { name: 'Example shared-notes.ts' }),
    );
    await expect(items(there)).toHaveText(['from the first tab']);
    await write(there, 'from the second');
    await expect(items(live)).toHaveText([
      'from the first tab',
      'from the second',
    ]);
    await second.close();
  },

  'guide/by-region': (live) =>
    changes(live.getByRole('list'), () => choose(live, 'APAC')),
  'guide/sql-tag': async (live) => {
    const found = live.getByRole('definition').last();
    await expect(found).toHaveText('0');
    await live.getByRole('textbox').fill('EMEA');
    await expect(found).toHaveText(/^\d{5}$/);
  },
  'guide/optional-filters': async (live) => {
    await choose(live, 'EMEA');
    await expect(items(live)).toHaveText(Array(5).fill(/EMEA: /));
  },
  'guide/search-words': async (live) => {
    await expect(items(live)).toHaveText(
      Array(5).fill(/Rubber duck|Duck boots/),
    );
    await live.getByRole('searchbox').fill('boots du');
    await expect(items(live)).toHaveText(Array(5).fill(/Duck boots/));
  },
  'guide/debounce': async (live) => {
    await expect(items(live)).toHaveText(Array(5).fill(/duck/i));
    await live.getByRole('searchbox').fill('boots');
    await expect(items(live)).toHaveText(Array(5).fill(/Duck boots/));
  },
  'guide/time-limit': async (live) => {
    await expect(live.getByText('Total:')).toBeVisible();
    await live.getByRole('button', { name: 'Add up for hours' }).click();
    await live.getByRole('button', { name: 'Start again' }).click();
    await expect(live.getByText('Total:')).toBeVisible();
  },
  'guide/sort-by': (live) =>
    changes(live.getByRole('table'), () => choose(live, 'quantity')),
  'guide/keep-previous': async (live) => {
    await expect(items(live)).toHaveCount(12);
    await changes(live.getByRole('list').last(), () => choose(live, 'APAC'));
    await expect(items(live)).toHaveCount(12);
  },
  'guide/one-row': async (live) => {
    await expect(live.getByText(/[\d,]+ orders/)).not.toHaveText('0 orders');
    await expect(
      live.getByText(/The largest: \w+ \w+, \$[\d.]+/),
    ).toBeVisible();
    await choose(live, 'Mars');
    await expect(live.getByText('0 orders', { exact: true })).toBeVisible();
    await expect(live.getByText('The largest')).toBeHidden();
  },
  'guide/wait-for-value': async (live) => {
    await expect(live.getByText('The resource is idle')).toBeVisible();
    await live.getByRole('spinbutton').fill('42');
    await expect(live.getByText('The resource is resolved')).toBeVisible();
    await expect(live.getByText(/\w+ \w+, \$[\d.]+/)).toBeVisible();
  },
  'guide/chain': async (live) => {
    await expect(live.getByText('Ana works in EMEA')).toBeVisible();
    await changes(live.getByRole('list'), () => choose(live, '3'));
    await expect(live.getByText('Chen works in APAC')).toBeVisible();
  },
  'guide/picked-file': async (live) => {
    const open = (name: string, text: string) =>
      live.getByLabel('Data file').setInputFiles(asFiles([{ name, text }]));
    await open('ducks.csv', 'duck,price\nTeal,7.25\nMallard,12.5');
    await expect(rows(live)).toHaveText([
      /Column/,
      /duck\s*VARCHAR\s*Mallard\s*Teal/,
      /price\s*DOUBLE\s*7.25\s*12.5/,
    ]);
    await open('empty.csv', '');
    await expect(alert(live)).toContainText('the file is empty');
    await open('ponds.csv', 'pond\n1\n2');
    await expect(rows(live)).toHaveText([/Column/, /pond\s*BIGINT\s*1\s*2/]);
  },
  'guide/app-rows': async (live) => {
    await expect(items(live)).toHaveText([/Smew: 3 a day/, /Teal: 9.5 a day/]);
    await live.getByRole('button', { name: 'I saw a smew' }).click();
    await expect(items(live)).toHaveText([/Smew: 2 a day/, /Teal: 9.5 a day/]);
  },
  'guide/remove': async (live) => {
    await expect(items(live)).toHaveCount(3);
    await live.getByRole('button', { name: 'Done' }).first().click();
    await expect(items(live)).toHaveCount(2);
  },
  'guide/resolver': async (live) => {
    await press(live, 'Open order 2');
    await expect(live.getByText('Order 2: Duck pond $373.61')).toBeVisible();
  },
  'guide/guard': async (live) => {
    await press(live, 'Open order 2');
    await expect(live.getByText('Order 2 opens.')).toBeVisible();
    await press(live, 'Open order 3');
    await expect(live.getByText('Order 3 does not open')).toBeVisible();
  },
  'guide/switch-map': async (live) => {
    await expect(items(live)).toHaveCount(5);
    await live.getByRole('searchbox').fill('no such product');
    await expect(items(live)).toHaveText(['No orders']);
  },
  'guide/store-write': async (live) => {
    await live.getByLabel('New task').fill("Count the ducks' eggs");
    await press(live, 'Add');
    await expect(items(live).last()).toHaveText("Count the ducks' eggs");
  },

  'guide/validate-rows': async (live) => {
    await expect(items(live)).toHaveCount(3);
    await live.getByRole('checkbox').check();
    await expect(alert(live)).toHaveText(/Row 1[^]*at region/);
    await live.getByRole('checkbox').uncheck();
    await expect(items(live)).toHaveCount(3);
  },
  'guide/parse-function': (live) =>
    expect(live.getByRole('option')).toHaveCount(6),

  'guide/types': (live) => expect(rows(live)).toHaveCount(11),
  'guide/dates': async (live) => {
    await expect(items(live)).toHaveText([/UTC Mar 1/, /zone Feb 28/]);
    await choose(live, 'Tokyo');
    await expect(items(live)).toHaveText([/UTC Mar 1/, /zone Mar 1/]);
  },
  'guide/picked-date': async (live) => {
    await expect(items(live)).toHaveCount(5);
    await live.getByLabel('Ordered on').fill('2027-01-01');
    await expect(live.getByText('No orders on this day')).toBeVisible();
  },
  'guide/columns': (live) =>
    expect(rows(live)).toContainText(['name', 'id', 'ordered_on']),
  'guide/validate-first': (live) =>
    expect(live.getByText(/100,000 orders, on average \$2\d\d/)).toBeVisible(),
  'guide/arrow': async (live) => {
    await expect(live.getByText('100,000 orders')).toBeVisible();
    await expect(live.locator('rect')).toHaveCount(40);
    await live.getByRole('slider').fill('10');
    await expect(live.locator('rect')).toHaveCount(10);
  },
  'guide/pages': async (live) => {
    await expect(live.getByText(/Page 1 of \d,\d{3}/)).toBeVisible();
    await expect(items(live)).toHaveCount(5);
    await changes(live.getByRole('list'), () => press(live, 'Next'));
    await expect(live.getByText(/Page 2 of/)).toBeVisible();
    await choose(live, 'Mars');
    await expect(live.getByText('Page 1 of 1')).toBeVisible();
    await expect(items(live)).toHaveCount(0);
  },
  'guide/save-file': async (live) => {
    await choose(live, 'APAC');
    const download = live.page().waitForEvent('download');
    await press(live, 'Save as CSV');
    const file = await download;
    expect(file.suggestedFilename()).toBe('orders.csv');
    expect(readFileSync(await file.path(), 'utf8')).toMatch(
      /^id,ordered_on,region,product,quantity,amount\n(\d+,2026-\d\d-\d\d,APAC,[^\n]+\n)+$/,
    );
  },

  'guide/errors': async (live) => {
    await expect(live.getByText('Did you mean product?')).toBeVisible();
    // As in the table on the page.
    await expect(live).toContainText(/"product",\s+"amount",/);
    await choose(live, 'SELECT INTERVAL 1 DAY AS wait');
    await expect(live.getByText('Change these columns: wait')).toBeVisible();
  },

  'testing/region-totals': async (live) => {
    await expect(items(live)).toHaveCount(3);
    await changes(live.getByRole('list'), () =>
      live.getByRole('slider').fill('490'),
    );
  },
  'testing/latest-orders': async (live) => {
    await expect(items(live)).toHaveCount(5);
    await changes(live.getByRole('list'), () => choose(live, 'APAC'));
    await expect(items(live)).toHaveCount(5);
  },

  'guide/show-download': async (live) => {
    // What it shows on the way is in show-download.spec.ts, as the file may be in the cache here.
    await press(live, 'Start DuckDB');
    await expect(live.getByText('DuckDB is ready')).toBeVisible();
  },
  'guide/transaction': async (live) => {
    await expect(items(live)).toHaveText(['North 12 ducks', 'South 3 ducks']);
    await press(live, 'Move one, but fail in the middle');
    await expect(alert(live)).toHaveText('Something went wrong');
    await press(live, 'Move one duck');
    await expect(items(live)).toHaveText(['North 11 ducks', 'South 4 ducks']);
    await expect(alert(live)).toHaveCount(0);
  },

  'guide/ngrx-store': (live) =>
    changes(live.getByRole('list'), () => press(live, 'APAC')),
  'demo/orders-explorer': async (live) => {
    await expect(items(live)).toHaveCount(3);
    await live.getByRole('searchbox').fill('no such product');
    const nothing = live.getByText('No orders match these filters.');
    await expect(nothing).toBeVisible();
    await press(live, 'Reset');
    await expect(nothing).toBeHidden();
    await expect(live.getByRole('slider')).toHaveValue('0');
  },
  'guide/tanstack-query': async (live) => {
    await expect(items(live)).toHaveCount(5);
    const time = live.getByText(/Rows from/);
    const first = (await time.textContent()) ?? '';
    await changes(live.getByRole('list'), () => press(live, 'APAC'));
    // From the cache, so with its first time.
    await changes(live.getByRole('list'), () => press(live, 'EMEA'));
    await expect(time).toHaveText(first);
  },

  'guide/tanstack-refresh': (live) => loadsAgain(live),

  'components/styles': async (live) => {
    await press(live, 'Run');
    await expect(live.getByText('100 rows')).toBeVisible();
  },
  'components/sql-editor': async (live) => {
    await press(live, 'Run');
    await expect(rows(live)).toHaveCount(4);
  },
  'components/cancel': async (live) => {
    await press(live, 'Run');
    await expect(live.getByText('The resource is loading')).toBeVisible();
    await press(live, 'Cancel');
    await expect(live.getByText('The resource is idle')).toBeVisible();
  },
  'components/columns': async (live) => {
    await press(live, 'Run');
    await expect(live.getByRole('columnheader')).toHaveText([
      'id (number)',
      'ordered_on (date)',
      'product (string)',
    ]);
    await expect(rows(live).last()).toHaveText(/\w{3} \d+, 2026/);
  },
  'components/checked-rows': async (live) => {
    await press(live, 'Run');
    await expect(alert(live)).toHaveText(
      /^Row 5\n✖ Too small: .+\n.+ amount$/,
    );
    await live
      .getByRole('textbox')
      .fill('SELECT id, region, amount FROM orders LIMIT 5');
    await press(live, 'Run');
    await expect(live.getByRole('status')).toHaveText(
      '✓ Every row is an order',
    );
    await expect(rows(live)).toHaveCount(6);
  },
  'components/editor-labels': async (live) => {
    await expect(live.getByLabel('Zapytanie SQL')).toBeVisible();
    await press(live, 'English');
    await expect(live.getByLabel('SQL', { exact: true })).toBeVisible();
    await press(live, 'Polski');
    await live.getByLabel('Zapytanie SQL').fill('SELECT nope');
    await press(live, 'Uruchom');
    await expect(alert(live)).toHaveText(/nope/);
  },
  'components/headless-editor': async (live) => {
    await press(live, 'Go');
    await expect(live.getByText('100 rows')).toBeVisible();
  },
  'components/schema-tree': async (live) => {
    await live.getByRole('treeitem', { name: 'orders' }).click();
    await press(live, 'Count');
    await expect(live.getByText('main.orders has 100000 rows')).toBeVisible();
  },
  'components/tree-labels': async (live) => {
    await expect(live.getByRole('tree', { name: 'Tabele' })).toBeVisible();
    await live.getByRole('searchbox', { name: 'Szukaj tabel' }).fill('zzz');
    await expect(live.getByText('Nic nie pasuje do „zzz”.')).toBeVisible();
  },
  'components/headless-tree': async (live) => {
    const before = await live.getByRole('treeitem').count();
    await live.getByRole('treeitem', { name: 'orders' }).click();
    await expect(live.getByRole('treeitem')).not.toHaveCount(before);
  },
  'components/file-upload': async (live) => {
    await pick(live, 'Add files', { name: 'Q1 Sales.csv', text: 'id\n1\n2' });
    await expect(
      live.getByRole('treeitem', { name: 'q1_sales' }),
    ).toBeVisible();
  },
  'components/upload-labels': async (live) => {
    await pick(
      live,
      'Dodaj pliki',
      { name: 'stawy.csv', text: 'id\n1\n2' },
      { name: 'photo.png', text: '' },
    );
    await expect(live.getByText('2 wiersze')).toBeVisible();
    await expect(live.getByText('photo.png: nie można')).toBeVisible();
    await press(live, 'Usuń z listy: stawy.csv');
    await expect(live.getByText('2 wiersze')).toHaveCount(0);
  },
  'components/upload-options': async (live) => {
    await pick(live, 'Add files', { name: 'ducks.log', text: 'id\n1\n2' });
    await expect(items(live)).toContainText(['ducks']);
  },
  'components/dropzone': async (live) => {
    await pick(
      live,
      'choose them',
      { name: 'ponds.csv', text: 'id\n1' },
      { name: 'photo.png', text: '' },
    );
    await expect(items(live)).toHaveText([
      'ponds.csv done',
      'photo.png not taken: type',
    ]);
  },

  'examples/revenue-by-region': async (live) => {
    await expect(items(live)).toHaveCount(3);
    await changes(live.getByText(/orders match/), () =>
      live.getByRole('slider').fill('500'),
    );
  },
  'examples/order-search': async (live) => {
    await live.getByRole('searchbox').fill('boots');
    await expect(items(live)).toHaveText(
      Array(5).fill(/Duck boots, \w{3} \d+, 2026 \$[\d.]+/),
    );
    const first = (await items(live).first().textContent()) ?? '';
    await press(live, 'Next');
    await expect(items(live).first()).not.toHaveText(first);
    await press(live, 'Previous');
    await expect(items(live).first()).toHaveText(first);
    await live.getByRole('searchbox').fill('no such product');
    await expect(live.getByText('No orders')).toBeVisible();
  },
  'examples/csv-viewer': async (live) => {
    const open = (text: string) =>
      live
        .getByLabel('CSV file')
        .setInputFiles(asFiles([{ name: 'any.csv', text }]));
    await open('duck,price\nTeal,7.25\nMallard,12.5');
    await expect(rows(live)).toHaveText([
      /duck\s*price/,
      /Teal\s*7.25/,
      /Mallard\s*12.5/,
    ]);
    await open('city,people\nGdańsk,486000');
    await expect(rows(live)).toHaveText([/city\s*people/, /Gdańsk\s*486000/]);
  },
  'examples/notes': async (live) => {
    await expect(live.getByText('No notes yet')).toBeVisible();
    for (const note of ["it's a duck", 'second']) {
      await live.getByLabel('New note').fill(note);
      await press(live, 'Add');
      await expect(live.getByText(note)).toBeVisible();
    }
    await expect(items(live)).toHaveText(["it's a duck", 'second']);
  },
  'examples/sql-editor': async (live) => {
    const run = async (text: string) => {
      await live.getByLabel('SQL').fill(text);
      await press(live, 'Run');
    };
    await press(live, 'Run');
    await expect(live.getByText('Did you mean product?')).toBeVisible();
    await run('SELECT product FROM orders ORDER BY id LIMIT 1');
    await expect(live.getByText(/"product": "/)).toBeVisible();
    // DuckDB runs this one, but its result cannot be read.
    await run('SELECT INTERVAL 1 DAY AS wait');
    await expect(alert(live)).toHaveText(/holds INTERVAL values/);
  },
  'examples/ngrx-zod': async (live) => {
    await expect(items(live)).toHaveText(
      Array(5).fill(/EMEA, \w{3} \d+, 2026 \$[\d.]+/),
    );
    await choose(live, 'APAC');
    await expect(items(live)).toHaveText(Array(5).fill(/APAC, /));
    await live.getByRole('checkbox').check();
    await expect(alert(live)).toHaveText(/Row 0[^]*at amount/);
    await live.getByRole('checkbox').uncheck();
    await expect(items(live)).toHaveCount(5);
  },

  // Its own tests are in workbench.spec.ts.
  workbench: (live) =>
    expect(
      live
        .frameLocator('iframe')
        .getByRole('treeitem')
        .filter({ hasText: 'ducks' }),
    ).toBeVisible(),
};

/** These keep a file, which not every browser allows in the private windows of Playwright. */
const NEED_STORAGE = [
  'guide/kept-notes',
  'guide/second-tab',
  'guide/shared-notes',
];

async function noStorage(live: Locator, otherwise: Locator) {
  const refused = live
    .getByText('no private storage')
    .filter({ visible: true });
  await expect(refused.or(otherwise)).toBeVisible();
  return refused.isVisible();
}

// One page for all tests, in order. So DuckDB downloads and starts once, as for a reader.
test.describe.configure({ mode: 'default', timeout: 120_000 });
let context: BrowserContext;
let page: Page;
let errors: string[] = [];

test.beforeAll(async ({ browser }) => {
  context = await browser.newContext();
  page = await context.newPage();
  page.on('pageerror', (error) => errors.push(error.message));
});
test.beforeEach(() => {
  errors = [];
});
test.afterAll(() => context.close());

/** Goes to a page of the docs with a click in the sidebar, so that DuckDB keeps running. */
async function visit(path: string) {
  const sidebar = page.locator('.VPSidebar');
  if (path === '') return void (await page.goto(`${SITE}/`));
  // The home page has none, and neither has a new tab.
  if (!(await sidebar.isVisible())) await page.goto(`${SITE}/api`);
  await sidebar.locator(`a[href="/ngx-duckkit/${path}"]`).click();
  await expect(page).toHaveURL(`${SITE}/${path}`);
  // The address changes before the page does, and the old page may have as many examples.
  const name = `/ngx-duckkit/${path}`.replaceAll('/', '_');
  await expect(page.locator(`.vp-doc.${name}`)).toBeVisible();
}

for (const { path, examples } of PAGES) {
  test(`/${path}: ${examples.join(', ')}`, async () => {
    await visit(path);
    const cards = page.getByRole('group', { name: /^Example / });
    await expect(cards).toHaveCount(examples.length);

    for (const [i, name] of examples.entries()) {
      await test.step(name, async () => {
        const card = cards.nth(i);
        const live = await openLive(card);
        await expect(live.getByText('Starting DuckDB')).toHaveCount(0);
        if (name !== 'workbench' && !NEED_STORAGE.includes(name)) {
          await expect(card.locator('.note')).toHaveText(
            /^(Ready|Running in your browser|DuckDB started in [\d.]+ s)$/,
          );
        }
        await CHECKS[name]?.(live);
      });
    }

    await test.step('accessibility', async () => {
      const { violations } = await new AxeBuilder({ page })
        .include('.vp-doc')
        .analyze();
      expect(
        violations.map(({ id, nodes }) => [id, nodes.map((n) => n.html)]),
      ).toEqual([]);
    });

    await test.step('fits a phone', async () => {
      const size = page.viewportSize();
      await page.setViewportSize({ width: 375, height: 812 });
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth - innerWidth,
        ),
      ).toBe(0);
      if (size) await page.setViewportSize(size);
    });

    expect(errors).toEqual([]);
  });
}

test('every check is for an example in the docs', () => {
  const examples = PAGES.flatMap((it) => it.examples);
  expect(Object.keys(CHECKS).filter((it) => !examples.includes(it))).toEqual(
    [],
  );
});

test('shows the code of an example, all of it, and its other files', async () => {
  await visit('guide/queries');
  const card = page.getByRole('group', { name: 'Example by-region.ts' });
  const code = card.getByRole('tabpanel', { name: 'Code' });
  await expect(code).toContainText('sqlResource<Order>');
  await expect(code.getByText('@Component').first()).toBeHidden();
  await press(code, 'Show the whole file');
  await expect(code.getByText('@Component').first()).toBeVisible();

  // The two tabs work with the arrow keys too.
  await card.getByRole('tab', { name: 'Code' }).press('ArrowRight');
  await expect(card.getByRole('tab', { name: 'Live' })).toBeFocused();
  await expect(items(card)).toHaveCount(5);

  await visit('guide/getting-started');
  const orders = page.getByRole('group', { name: 'Example orders.ts' });
  const config = orders.getByText('provideDuckDB').last();
  await expect(config).toBeHidden();
  await press(orders, 'app.config.ts');
  await expect(config).toBeVisible();
});

test('the clip has the colors of the page', async ({ page: tab }) => {
  await tab.goto(`${SITE}/`);
  const clip = tab.locator('video.clip');
  const shows = async (colors: string) => {
    for (const [name, type] of Object.entries({ src: 'mp4', poster: 'png' })) {
      const file = `/ngx-duckkit/clips/sql-editor-${colors}.${type}`;
      await expect(clip).toHaveAttribute(name, file);
      expect((await tab.request.get(new URL(file, SITE).href)).ok()).toBe(true);
    }
  };
  await shows('light');
  await tab.getByRole('switch', { name: 'Switch to dark theme' }).click();
  await shows('dark');
});

test('keeps DuckDB running from page to page', async () => {
  for (const path of ['examples/revenue-by-region', 'examples/order-search']) {
    await visit(path);
    await expect(items(page.locator('.live')).first()).toContainText('$');
  }
  await expect(page.locator('.note')).toHaveText('Running in your browser');
});

test.describe('when the files of an example are gone', () => {
  /** Opens the schema tree from another page. The first `loads` of the page do not get the files. */
  async function openTree(tab: Page, loads: number) {
    let load = 0;
    tab.on('request', (request) => {
      if (request.isNavigationRequest()) load++;
    });
    await tab.route('**/live/chunk-*.js', (route) =>
      load <= loads ? route.fulfill({ status: 404 }) : route.continue(),
    );
    await tab.goto(`${SITE}/components/`);
    await tab
      .getByRole('main')
      .getByRole('link', { name: 'ngx-duckkit-schema-tree' })
      .click();
    await expect(tab).toHaveURL(`${SITE}/components/schema-tree`);
    return {
      card: tab.getByRole('group', { name: /^Example / }).first(),
      loads: () => load,
    };
  }

  test('gets those of the new deploy', async ({ page: tab }) => {
    const { card } = await openTree(tab, 1);
    await expect(card.getByRole('treeitem').first()).toBeVisible();
  });

  test('gets the page of the new deploy too', async ({ page: tab }) => {
    await tab.goto(`${SITE}/components/`);
    await tab.evaluate(() => {
      const { __VP_HASH_MAP__: map } = window as unknown as {
        __VP_HASH_MAP__: Record<string, string>;
      };
      map['components_schema-tree.md'] = 'gone';
    });
    const reloaded = tab.waitForEvent('load');
    await tab
      .getByRole('main')
      .getByRole('link', { name: 'ngx-duckkit-schema-tree' })
      .click();
    await reloaded;
    await expect(tab).toHaveURL(`${SITE}/components/schema-tree`);
    await expect(tab.getByRole('treeitem').first()).toBeVisible();
  });

  test('reloads only once', async ({ page: tab }) => {
    const { card, loads } = await openTree(tab, Infinity);
    await expect(card.getByText('The example did not load')).toBeVisible();
    expect(loads()).toBe(2);
  });
});
