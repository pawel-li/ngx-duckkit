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
import { sqlEditor } from './editor';

// A database in OPFS, in an app that uses it for everything at once: an NgRx store, TanStack
// Query and Table, the upload, the schema tree and the SQL editor.

const parquet = join(__dirname, 'fixtures/parquet_ducks.parquet');

interface Browser {
  readonly page: Page;
  context: BrowserContext;
  /** Quits the browser and starts it again, with the profile it had. */
  restart(): Promise<Page>;
}

// Playwright's own contexts are private windows, which some browsers give no OPFS.
const test = base.extend<{ browserOnDisk: Browser; url: string }>({
  // A file for each test: in Playwright's WebKit, all profiles share one OPFS.
  url: async ({ browserName }, use, { testId, retry }) => {
    await use(
      `/?persistent&file=${browserName}-${testId}-${retry}-${Date.now()}.db`,
    );
  },
  browserOnDisk: async ({ playwright, browserName, baseURL }, use) => {
    const profile = mkdtempSync(join(tmpdir(), 'ngx-duckkit-opfs-'));
    const launch = async () => {
      const context = await playwright[browserName].launchPersistentContext(
        profile,
        { baseURL },
      );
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
    await browser.context.close();
    rmSync(profile, { recursive: true, force: true });
  },
});

// Each reload starts DuckDB again, which takes seconds on a slow machine.
test.beforeEach(() => test.setTimeout(120_000));

const field = (page: Page, name: string) => page.getByTestId(name);
const store = (page: Page) =>
  page.getByRole('list', { name: 'Store' }).getByRole('listitem');
const table = (page: Page) => page.locator('tbody tr');
const item = (page: Page, name: string) =>
  page.getByRole('treeitem').filter({ hasText: name });

async function open(page: Page, url: string) {
  await page.goto(url);
  await ready(page);
}

async function ready(page: Page) {
  await expect(field(page, 'status')).toHaveText(/ready|error/, {
    timeout: 45_000,
  });
  await expect(field(page, 'error')).toBeEmpty();
  await expect(field(page, 'code')).toBeEmpty();
}

async function reload(page: Page) {
  await page.reload();
  await ready(page);
}

/** Runs SQL on the app's connection. Dates and the like come back as DuckDB's text. */
const run = (page: Page, text: string) =>
  page.evaluate(
    (text) =>
      (globalThis as unknown as { run(text: string): Promise<unknown[]> }).run(
        text,
      ),
    text,
  );

async function add(page: Page, name: string, price: number) {
  await page.getByLabel('Name', { exact: true }).fill(name);
  await page.getByLabel('Price', { exact: true }).fill(String(price));
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(store(page).filter({ hasText: name })).toBeVisible();
}

async function pick(page: Page, files: Parameters<FileChooser['setFiles']>[0]) {
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Add files' }).click();
  await (await chooser).setFiles(files);
}

const csv = (name: string, text: string) => ({
  name,
  mimeType: 'text/csv',
  buffer: Buffer.from(text),
});

test('keeps every row over many reloads', async ({ browserOnDisk, url }) => {
  const { page } = browserOnDisk;
  await open(page, url);
  // DuckDB-WASM loses what is only in its log at the second reload, so one is not enough.
  for (let visit = 1; visit <= 6; visit++) {
    await expect(store(page)).toHaveCount(visit - 1);
    await add(page, `duck-${visit}`, visit);
    await reload(page);
  }
  await expect(store(page)).toHaveCount(6);
  // Visits that write nothing keep it too.
  for (let visit = 0; visit < 3; visit++) await reload(page);
  await expect(store(page)).toHaveCount(6);
  await expect(field(page, 'starts')).toHaveText('1');
});

test('keeps the data when the browser quits', async ({
  browserOnDisk,
  url,
}) => {
  await open(browserOnDisk.page, url);
  await add(browserOnDisk.page, 'Teal', 7.25);

  for (let visit = 1; visit <= 3; visit++) {
    const page = await browserOnDisk.restart();
    await open(page, url);
    await expect(store(page)).toHaveCount(visit);
    await add(page, `duck-${visit}`, 10 + visit);
  }
});

test('works together with NgRx, TanStack, the upload, the tree and the editor', async ({
  browserOnDisk,
  url,
}) => {
  const { page } = browserOnDisk;
  const editor = sqlEditor(page);
  await open(page, url);
  await add(page, 'Mallard', 12.5);
  await add(page, 'Teal', 7.25);
  await add(page, 'Smew', 30);

  // Upload, then use the file in the editor next to the store's table.
  await pick(page, csv('prices 2026.csv', 'duck,extra\nTeal,1\nSmew,2\n'));
  await expect(item(page, 'prices_2026')).toBeVisible();
  await editor.type(
    'CREATE TABLE totals AS SELECT name, price + extra AS total FROM ducks JOIN prices_2026 ON name = duck',
  );
  await editor.runByButton();
  await expect(item(page, 'totals')).toBeVisible();
  // A write in the editor shows in the store and in the table.
  await editor.type("INSERT INTO ducks VALUES ('Gadwall', 1)");
  await editor.runByButton();
  await expect(store(page)).toHaveCount(4);
  await expect(table(page)).toHaveCount(4);

  for (let visit = 0; visit < 2; visit++) {
    await reload(page);

    // NgRx: the rows, and a filter in the state.
    await expect(store(page)).toHaveText([
      'Gadwall 1',
      'Teal 7.25',
      'Mallard 12.5',
      'Smew 30',
    ]);
    await page.getByLabel('Minimum price').fill('10');
    await expect(store(page)).toHaveText(['Mallard 12.5', 'Smew 30']);

    // TanStack Query and Table: all rows, sorted in the page.
    await expect(table(page)).toHaveCount(4);
    await page.getByRole('button', { name: 'Name', exact: true }).click();
    await expect(table(page).locator('td:first-child')).toHaveText([
      'Gadwall',
      'Mallard',
      'Smew',
      'Teal',
    ]);

    // The tree and completion know the tables of the last visit.
    for (const name of ['ducks', 'prices_2026', 'totals'])
      await expect(item(page, name)).toBeVisible();
    await editor.type('FROM totals WHERE totals.');
    await page.keyboard.press('Control+Space');
    await expect(page.locator('.cm-tooltip-autocomplete')).toContainText(
      'total',
    );
    await page.keyboard.press('Escape');
    await editor.type('SELECT name, total FROM totals ORDER BY total');
    await editor.runByButton();
    await expect(field(page, 'rows')).toHaveText(
      '[{"name":"Teal","total":8.25},{"name":"Smew","total":32}]',
    );
  }
});

test('gives a file its own table when one from the last visit has its name', async ({
  browserOnDisk,
  url,
}) => {
  const { page } = browserOnDisk;
  await open(page, url);
  await pick(page, csv('ponds.csv', 'id\n1\n'));
  await expect(item(page, 'ponds')).toBeVisible();
  await reload(page);
  await pick(page, csv('ponds.csv', 'id\n1\n2\n'));
  await expect(item(page, 'ponds_2')).toBeVisible();
  await reload(page);
  expect(
    await run(
      page,
      'SELECT (SELECT count(*) FROM ponds) AS a, (SELECT count(*) FROM ponds_2) AS b',
    ),
  ).toEqual([{ a: 1, b: 2 }]);
});

test('loads the tables of provideDuckDB() on the first visit only, and keeps changes to them', async ({
  browserOnDisk,
  url,
}) => {
  const { page } = browserOnDisk;
  let downloads = 0;
  page.on('request', (request) => {
    if (request.url().endsWith('origins.csv')) downloads++;
  });
  await open(page, url);
  const joined = 'FROM colors JOIN origins USING (name) ORDER BY name';
  expect(await run(page, joined)).toHaveLength(2);
  await run(page, `UPDATE colors SET color = 'pink' WHERE name = 'Teal'`);
  await run(page, `DROP TABLE origins`);

  await reload(page);
  const rows = await run(page, joined);
  expect(rows).toHaveLength(2);
  expect(rows).toContainEqual(
    expect.objectContaining({ name: 'Teal', color: 'pink' }),
  );
  // Again for the table that was dropped, and then no more.
  expect(downloads).toBe(2);
  await reload(page);
  expect(await run(page, joined)).toEqual(rows);
  expect(downloads).toBe(2);
});

test('needs neither the files nor the readers again for uploaded Parquet and JSON', async ({
  browserOnDisk,
  url,
}) => {
  const { page, context } = browserOnDisk;
  await open(page, url);
  await pick(page, [
    {
      name: 'more.json',
      mimeType: 'application/json',
      buffer: Buffer.from('[{"id": 3}, {"id": 4}]'),
    },
  ]);
  await expect(item(page, 'more')).toBeVisible();
  await pick(page, parquet);
  await expect(item(page, 'parquet_ducks')).toBeVisible();
  const before = await run(page, 'FROM parquet_ducks ORDER BY ALL');

  await context.route('https://extensions.duckdb.org/**', (route) =>
    route.abort(),
  );
  await reload(page);
  expect(await run(page, 'FROM parquet_ducks ORDER BY ALL')).toEqual(before);
  expect(await run(page, 'FROM more ORDER BY id')).toEqual([
    { id: 3 },
    { id: 4 },
  ]);
});

test('says that another tab has the database, and opens once it is closed', async ({
  browserOnDisk,
  url,
}) => {
  const { page, context } = browserOnDisk;
  await open(page, url);
  await add(page, 'Teal', 7.25);

  const second = await context.newPage();
  await second.goto(url);
  await expect(field(second, 'code')).toHaveText('storage-in-use');
  await expect(field(second, 'status')).toHaveText('error');
  // The first tab does not notice.
  await add(page, 'Smew', 30);

  await page.close();
  await second.getByRole('button', { name: 'Refresh' }).click();
  await ready(second);
  await expect(store(second)).toHaveText(['Teal 7.25', 'Smew 30']);
});

test('opens again after another page, also with the back button', async ({
  browserOnDisk,
  url,
}) => {
  const { page } = browserOnDisk;
  await open(page, url);
  await add(page, 'Teal', 7.25);
  for (let visit = 0; visit < 2; visit++) {
    await page.goto('/?components');
    await expect(page.getByText('No tables yet.')).toBeVisible();
    // A browser may keep the page it leaves, and its worker, for a while.
    if (visit === 0) await page.goBack();
    else await page.goto(url);
    await ready(page);
    await expect(store(page)).toHaveText(['Teal 7.25']);
  }
});

test('keeps what a transaction in the editor commits, and nothing of one it rolls back', async ({
  browserOnDisk,
  url,
}) => {
  const { page } = browserOnDisk;
  const editor = sqlEditor(page);
  await open(page, url);
  await editor.type(
    "BEGIN; INSERT INTO ducks VALUES ('Teal', 1); SET threads = 1; CREATE TABLE made AS FROM ducks; COMMIT",
  );
  await editor.runByButton();
  await expect(item(page, 'made')).toBeVisible();
  await editor.type(
    "BEGIN; INSERT INTO ducks VALUES ('Smew', 2); CREATE TABLE undone AS FROM ducks; ROLLBACK; CREATE TABLE after_it AS SELECT 1 AS i",
  );
  await editor.runByButton();
  await expect(item(page, 'after_it')).toBeVisible();

  await reload(page);
  await expect(store(page)).toHaveText(['Teal 1']);
  expect(await run(page, 'FROM made')).toHaveLength(1);
  await expect(item(page, 'undone')).toHaveCount(0);
});

test('keeps two databases apart, also open at once', async ({
  browserOnDisk,
  url,
}) => {
  const { page, context } = browserOnDisk;
  const second = await context.newPage();
  await open(page, url);
  await open(second, `${url}.two`);
  await add(page, 'Teal', 1);
  await add(second, 'Smew', 2);
  await reload(page);
  await reload(second);
  await expect(store(page)).toHaveText(['Teal 1']);
  await expect(store(second)).toHaveText(['Smew 2']);
});

test('opens the file again after the worker crashes', async ({
  browserOnDisk,
  url,
}) => {
  const { page } = browserOnDisk;
  await open(page, url);
  await add(page, 'Teal', 7.25);

  await page.workers()[0].evaluate(() => {
    setTimeout(() => {
      throw new Error('crash');
    });
  });
  await expect(field(page, 'code')).toHaveText('worker-failed');
  await page.getByRole('button', { name: 'Refresh' }).click();
  await ready(page);
  await expect(field(page, 'starts')).toHaveText('2');
  await expect(store(page)).toHaveText(['Teal 7.25']);
  await add(page, 'Smew', 30);
  await reload(page);
  await expect(store(page)).toHaveCount(2);
});

test('keeps what was committed next to a transaction that was not', async ({
  browserOnDisk,
  url,
}) => {
  const { page } = browserOnDisk;
  await open(page, url);
  await page.evaluate(async () => {
    const { duckdb } = globalThis as unknown as {
      duckdb: {
        database(): Promise<{
          connect(): Promise<{ query(text: string): Promise<unknown> }>;
        }>;
      };
    };
    const connection = await (await duckdb.database()).connect();
    await connection.query('CREATE TABLE open_one (i INTEGER)');
    await connection.query('BEGIN');
    await connection.query('INSERT INTO open_one VALUES (1)');
  });
  // DuckDB may not be able to empty its log while a transaction is open.
  await add(page, 'Teal', 7.25);
  await add(page, 'Smew', 30);

  for (let visit = 0; visit < 3; visit++) {
    await reload(page);
    await expect(store(page)).toHaveText(['Teal 7.25', 'Smew 30']);
    expect(await run(page, 'FROM open_one')).toEqual([]);
  }
});

test('keeps updates, deletes, changed tables and every kind of object and value', async ({
  browserOnDisk,
  url,
}) => {
  const { page } = browserOnDisk;
  await open(page, url);
  for (const text of [
    `CREATE SCHEMA raw`,
    `CREATE TYPE mood AS ENUM ('calm', 'loud')`,
    `CREATE SEQUENCE ids START 5`,
    `CREATE TABLE raw.kinds AS SELECT 12.34::DECIMAL(6, 2) AS d, 9007199254740993::BIGINT::VARCHAR AS big, DATE '2026-12-23' AS day, 'loud'::mood AS m, [1, 2] AS list, {'a': 'ą'} AS s, NULL::INTEGER AS none, '🦆' AS duck`,
    `CREATE TABLE changed (id INTEGER PRIMARY KEY, old VARCHAR)`,
    `INSERT INTO changed SELECT i, 'x' FROM range(10) t(i)`,
    `DELETE FROM changed WHERE id > 2`,
    `UPDATE changed SET old = 'y' WHERE id = 1`,
    `ALTER TABLE changed ADD COLUMN extra INTEGER DEFAULT 7`,
    `CREATE VIEW seen AS SELECT id, extra FROM changed WHERE old = 'y'`,
    `CREATE TABLE gone (i INTEGER)`,
    `DROP TABLE gone`,
    `SELECT nextval('ids')`,
  ])
    await run(page, text);
  const kinds = 'SELECT * REPLACE (day::VARCHAR AS day) FROM raw.kinds';
  const before = await run(page, kinds);
  expect(before).toHaveLength(1);

  for (let visit = 0; visit < 2; visit++) await reload(page);
  expect(await run(page, kinds)).toEqual(before);
  expect(await run(page, 'FROM changed ORDER BY id')).toEqual([
    { id: 0, old: 'x', extra: 7 },
    { id: 1, old: 'y', extra: 7 },
    { id: 2, old: 'x', extra: 7 },
  ]);
  expect(await run(page, 'FROM seen')).toEqual([{ id: 1, extra: 7 }]);
  expect(await run(page, `SELECT nextval('ids') AS n`)).toEqual([{ n: 6 }]);
  await expect(run(page, 'FROM gone')).rejects.toThrow(/gone/);
  // The key still guards the table.
  await expect(
    run(page, `INSERT INTO changed VALUES (1, 'z', 1)`),
  ).rejects.toThrow(/key/i);
});

test('keeps a large table whole', async ({ browserOnDisk, url }) => {
  const { page } = browserOnDisk;
  await open(page, url);
  await run(
    page,
    `CREATE TABLE large AS SELECT i, md5(i::VARCHAR) AS text FROM range(400000) t(i)`,
  );
  const sum = `SELECT count(*) AS n, sum(i)::DOUBLE AS i, bit_xor(hash(text))::VARCHAR AS h FROM large`;
  const before = await run(page, sum);
  for (let visit = 0; visit < 2; visit++) {
    await reload(page);
    expect(await run(page, sum)).toEqual(before);
  }
});

test('keeps many writes sent at once', async ({ browserOnDisk, url }) => {
  const { page } = browserOnDisk;
  await open(page, url);
  await page.evaluate(() => {
    const { run } = globalThis as unknown as {
      run(text: string): Promise<unknown>;
    };
    return Promise.all(
      Array.from({ length: 100 }, (_, i) =>
        run(`INSERT INTO ducks VALUES ('duck-${i}', ${i})`),
      ),
    );
  });
  for (let visit = 0; visit < 2; visit++) await reload(page);
  expect(
    await run(page, 'SELECT count(*) AS n, sum(price) AS p FROM ducks'),
  ).toEqual([{ n: 100, p: 4950 }]);
});

test('still opens after a page that went away in the middle of a write', async ({
  browserOnDisk,
  url,
}) => {
  const { page } = browserOnDisk;
  await open(page, url);
  await add(page, 'Teal', 7.25);
  await run(page, 'CREATE TABLE parts (part INTEGER, i INTEGER)');

  for (const [part, wait] of [0, 30, 150, 400].entries()) {
    // Not waited for: the reload cuts it off.
    await page.evaluate((part) => {
      const { run } = globalThis as unknown as {
        run(text: string): Promise<unknown>;
      };
      run(`INSERT INTO parts SELECT ${part}, i FROM range(500000) t(i)`).catch(
        () => undefined,
      );
    }, part);
    await page.waitForTimeout(wait);
    await reload(page);
    // Each write is there as a whole, or not at all.
    const counts = (await run(
      page,
      'SELECT part, count(*) AS n FROM parts GROUP BY part',
    )) as { n: number }[];
    expect(counts.every(({ n }) => n === 500_000)).toBe(true);
    await expect(store(page)).toHaveText(['Teal 7.25']);
  }
});

test('says so when the browser gives no OPFS, rather than go on in memory', async ({
  browserOnDisk,
  url,
}) => {
  const { page } = browserOnDisk;
  await page.addInitScript(() => {
    StorageManager.prototype.getDirectory = () =>
      Promise.reject(new DOMException('denied', 'SecurityError'));
  });
  await page.goto(url);
  await expect(field(page, 'code')).toHaveText('storage-unsupported');
  await expect(field(page, 'starts')).toHaveText('0');
});
