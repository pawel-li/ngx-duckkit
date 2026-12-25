import { Page, expect } from '@playwright/test';
import { sqlEditor } from './editor';
import {
  Browser,
  add,
  csv,
  field,
  item,
  open,
  parquet,
  pick,
  ready,
  reload,
  run,
  store,
  table,
  test,
} from './persistent';

// One database in OPFS that all tabs of the app use at the same time: opfs(…, { shared: true }).

// Each start of DuckDB takes seconds on a slow machine.
test.beforeEach(() => test.setTimeout(120_000));

/** How many tabs run DuckDB. */
const workers = (pages: readonly Page[]) =>
  pages.reduce((sum, page) => sum + page.workers().length, 0);

/** Opens the app in tabs, one after another, so that the first one runs DuckDB. */
async function openTabs(
  { page, context }: Browser,
  url: string,
  count = 2,
): Promise<Page[]> {
  const pages = [page];
  while (pages.length < count) pages.push(await context.newPage());
  for (const tab of pages) await open(tab, `${url}&shared`);
  expect(page.workers()).toHaveLength(1);
  expect(workers(pages)).toBe(1);
  return pages;
}

/** Closes the tab that runs DuckDB, and waits until one of the `others` does. */
async function close(host: Page, others: readonly Page[]) {
  await host.close();
  // WebKit says that a page is closed while it still ends. What another tab writes until it knows
  // fails with `tab-closed`: there are tests for that below.
  await expect.poll(() => workers(others)).toBe(1);
}

const refresh = (page: Page) =>
  page.getByRole('button', { name: 'Refresh' }).click();

test('has all tabs read and write, and each show what the others change', async ({
  browserOnDisk,
  url,
}) => {
  const pages = await openTabs(browserOnDisk, url, 3);
  const [a, b, c] = pages;
  await add(a, 'Teal', 7.25);
  for (const page of [b, c])
    await expect(store(page)).toHaveText(['Teal 7.25']);
  await add(c, 'Smew', 30);
  for (const page of [a, b])
    await expect(store(page)).toHaveText(['Teal 7.25', 'Smew 30']);

  for (const page of pages) {
    await ready(page);
    await expect(field(page, 'starts')).toHaveText('1');
  }
  expect(workers(pages)).toBe(1);
});

test('starts DuckDB once, and loads each table once, for tabs that open together', async ({
  browserOnDisk,
  url,
}) => {
  const { page, context } = browserOnDisk;
  const pages = [page];
  while (pages.length < 4) pages.push(await context.newPage());
  let downloads = 0;
  context.on('request', (request) => {
    if (request.url().endsWith('origins.csv')) downloads++;
  });
  await Promise.all(pages.map((tab) => open(tab, `${url}&shared`)));
  expect(workers(pages)).toBe(1);
  expect(downloads).toBe(1);

  await Promise.all(pages.map((tab, i) => add(tab, `duck-${i}`, i)));
  for (const tab of pages)
    await expect(store(tab)).toHaveText([
      'duck-0 0',
      'duck-1 1',
      'duck-2 2',
      'duck-3 3',
    ]);
});

test('goes on in the next tab when the one that runs DuckDB closes', async ({
  browserOnDisk,
  url,
}) => {
  const [a, b, c] = await openTabs(browserOnDisk, url, 3);
  await add(a, 'Teal', 7.25);
  await close(a, [b, c]);
  await add(b, 'Smew', 30);
  await expect(store(c)).toHaveText(['Teal 7.25', 'Smew 30']);
  expect(workers([b, c])).toBe(1);

  await close(b, [c]);
  await add(c, 'Eider', 11);
  await ready(c);
  // It is all in the file, also what a tab wrote that did not have it open.
  await reload(c);
  await expect(store(c)).toHaveText(['Teal 7.25', 'Eider 11', 'Smew 30']);
});

test('keeps the rows, and the tabs together, over reloads of any of them', async ({
  browserOnDisk,
  url,
}) => {
  const pages = await openTabs(browserOnDisk, url);
  for (let visit = 1; visit <= 4; visit++) {
    const page = pages[visit % 2];
    await add(page, `duck-${visit}`, visit);
    await reload(page);
    for (const tab of pages) await expect(store(tab)).toHaveCount(visit);
  }
  expect(workers(pages)).toBe(1);
});

test('gives the database to the other tab while a page is away, and has it back with the back button', async ({
  browserOnDisk,
  url,
}) => {
  const [a, b] = await openTabs(browserOnDisk, url);
  await add(a, 'Teal', 7.25);
  await a.goto('/?components');
  await add(b, 'Smew', 30);

  await a.goBack();
  await expect(store(a)).toHaveText(['Teal 7.25', 'Smew 30']);
  await add(a, 'Eider', 11);
  await expect(store(b)).toHaveText(['Teal 7.25', 'Eider 11', 'Smew 30']);
});

test('has the upload, the tree, the editor and files work in a tab that does not run DuckDB', async ({
  browserOnDisk,
  url,
}) => {
  const [host, guest] = await openTabs(browserOnDisk, url);
  const editor = sqlEditor(guest);
  await add(host, 'Teal', 7.25);

  await pick(guest, csv('ponds.csv', 'duck,pond\nTeal,3\n'));
  await expect(item(guest, 'ponds')).toBeVisible();
  await pick(guest, parquet);
  await expect(item(guest, 'parquet_ducks')).toBeVisible();
  await editor.type('SELECT name, pond FROM ducks JOIN ponds ON name = duck');
  await editor.runByButton();
  await expect(field(guest, 'rows')).toHaveText('[{"name":"Teal","pond":3}]');

  await editor.type(
    "BEGIN; INSERT INTO ducks VALUES ('Smew', 30); UPDATE ducks SET price = price + 1; COMMIT",
  );
  await editor.runByButton();
  await expect(store(guest)).toHaveText(['Teal 8.25', 'Smew 31']);
  await expect(table(guest)).toHaveCount(2);

  const text = await guest.evaluate(() =>
    (
      globalThis as unknown as {
        save(text: string, name: string): Promise<string>;
      }
    ).save('SELECT name FROM ducks ORDER BY name', 'ducks.csv'),
  );
  expect(text).toBe('name\nSmew\nTeal\n');
  // An upload is a table like any other.
  expect(await run(host, 'SELECT pond FROM ponds')).toEqual([{ pond: 3 }]);
  expect(await run(host, 'FROM parquet_ducks')).not.toHaveLength(0);
  expect(guest.workers()).toHaveLength(0);
});

test('goes on in all tabs after the worker crashes', async ({
  browserOnDisk,
  url,
}) => {
  const pages = await openTabs(browserOnDisk, url);
  const [host, guest] = pages;
  await add(guest, 'Teal', 7.25);
  await host.workers()[0].evaluate(() => {
    setTimeout(() => {
      throw new Error('crash');
    });
  });
  await expect(field(host, 'code')).toHaveText('worker-failed');

  for (const page of [guest, host]) {
    await refresh(page);
    await ready(page);
    await expect(store(page)).toHaveText(['Teal 7.25']);
  }
  await add(host, 'Smew', 30);
  await expect(store(guest)).toHaveText(['Teal 7.25', 'Smew 30']);
  expect(workers(pages)).toBe(1);
});

test('loses no write, and does none twice, while tabs that run DuckDB close', async ({
  browserOnDisk,
  url,
}) => {
  const pages = await openTabs(browserOnDisk, url, 4);
  const writing = pages.slice(2).map((page, writer) =>
    page.evaluate(async (writer) => {
      const { run } = globalThis as unknown as {
        run(text: string): Promise<unknown>;
      };
      const done: string[] = [];
      const unsure: string[] = [];
      for (let i = 0; i < 60; i++) {
        const name = `${writer}-${i}`;
        await run(`INSERT INTO ducks VALUES ('${name}', ${i})`).then(
          () => done.push(name),
          (error: { code?: string }) => {
            if (error.code !== 'tab-closed') throw error;
            unsure.push(name);
          },
        );
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      return { done, unsure };
    }, writer),
  );
  for (const page of pages.slice(0, 2)) {
    await page.waitForTimeout(500);
    await page.close();
  }
  const results = await Promise.all(writing);
  const done = results.flatMap((result) => result.done);
  const unsure = results.flatMap((result) => result.unsure);
  // One in each writer at most, each time.
  expect(unsure.length).toBeLessThanOrEqual(4);

  const rows = (await run(pages[2], 'SELECT name FROM ducks')) as {
    name: string;
  }[];
  const names = rows.map(({ name }) => name);
  expect(new Set(names).size).toBe(names.length);
  expect(names).toEqual(expect.arrayContaining(done));
  expect([...done, ...unsure]).toEqual(expect.arrayContaining(names));
});

test('keeps all of a large write, or nothing, when the tab that runs it closes', async ({
  browserOnDisk,
  url,
}) => {
  const [host, writer] = await openTabs(browserOnDisk, url);
  await run(writer, 'CREATE TABLE parts (i INTEGER)');
  const written = run(
    writer,
    'INSERT INTO parts SELECT i FROM range(2000000) t(i)',
  ).then(
    () => true,
    (error: Error) => {
      expect(error.message).toContain('closed before it answered');
      return false;
    },
  );
  await host.waitForTimeout(100);
  await host.close();
  const isWritten = await written;
  const [{ n }] = (await run(writer, 'SELECT count(*) AS n FROM parts')) as {
    n: number;
  }[];
  expect(isWritten ? [2_000_000] : [0, 2_000_000]).toContain(n);
});

test('waits for a tab that has the file for itself, as one with an older release', async ({
  browserOnDisk,
  url,
}) => {
  const { page, context } = browserOnDisk;
  await open(page, url);
  await add(page, 'Teal', 7.25);

  const [second, third] = [await context.newPage(), await context.newPage()];
  await second.goto(`${url}&shared`);
  await expect(field(second, 'code')).toHaveText('storage-in-use', {
    timeout: 45_000,
  });
  await add(page, 'Smew', 30);
  await page.close();
  await refresh(second);
  await ready(second);
  await open(third, `${url}&shared`);
  for (const tab of [second, third])
    await expect(store(tab)).toHaveText(['Teal 7.25', 'Smew 30']);
});
