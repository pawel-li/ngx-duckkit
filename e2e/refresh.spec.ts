import { Page, test as base, expect } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { IncomingMessage, ServerResponse, createServer } from 'node:http';
import { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// DuckDB.refresh() with the real Web Worker, which downloads the files of some tables itself.

/** A server for the app whose data files can change, and that says how long to keep them. */
interface Server {
  readonly url: string;
  /** What it sends with the data files. */
  headers: Record<string, string>;
  /** The data files that differ from the app's own, by path. */
  readonly files: Map<string, string>;
}

const test = base.extend<{ server: Server; pageOnDisk: Page }>({
  server: async ({ baseURL }, use) => {
    const files = new Map<string, string>();
    const answer = async (
      { url = '/', method }: IncomingMessage,
      response: ServerResponse,
    ) => {
      const { pathname } = new URL(url, baseURL);
      const own = files.get(pathname);
      if (own !== undefined) {
        response.writeHead(200, {
          'content-type': 'text/csv',
          'content-length': Buffer.byteLength(own),
          ...server.headers,
        });
        response.end(method === 'HEAD' ? undefined : own);
        return;
      }
      const original = await fetch(new URL(url, baseURL));
      response.writeHead(original.status, {
        'content-type': original.headers.get('content-type') ?? '',
      });
      response.end(Buffer.from(await original.arrayBuffer()));
    };
    const listener = createServer((request, response) => {
      answer(request, response).catch((error: unknown) =>
        response.destroy(error as Error),
      );
    });
    await new Promise<void>((resolve) =>
      listener.listen(0, '127.0.0.1', resolve),
    );
    const { port } = listener.address() as AddressInfo;
    const server: Server = {
      url: `http://127.0.0.1:${port}`,
      headers: {},
      files,
    };
    await use(server);
    listener.closeAllConnections();
    await new Promise((resolve) => listener.close(resolve));
  },
  // Playwright's own contexts are private windows, which some browsers give no OPFS.
  pageOnDisk: async ({ playwright, browserName, baseURL }, use) => {
    const profile = mkdtempSync(join(tmpdir(), 'ngx-duckkit-refresh-'));
    const context = await playwright[browserName].launchPersistentContext(
      profile,
      { baseURL },
    );
    await use(context.pages()[0] ?? (await context.newPage()));
    await context.close();
    rmSync(profile, { recursive: true, force: true });
  },
});

interface Source {
  readonly table: string;
  readonly by: string;
  readonly path: string;
  /** The rows of the app's own file, cheapest first. */
  readonly rows: readonly [string, string];
}

const PRICES: Source = {
  table: 'prices',
  by: 'a URL that DuckDB downloads',
  path: '/data/prices.csv',
  rows: ['Teal 7.25', 'Mallard 12.5'],
};
const STOCK: Source = {
  table: 'stock',
  by: 'fromHttp()',
  path: '/data/stock.csv',
  rows: ['Smew 3', 'Gadwall 20'],
};
const SOURCES = [PRICES, STOCK];
/** The table that gets only the rows that changed. */
const ORDERS = {
  table: 'orders',
  rows: ['Teal 7.25', 'Eider 11', 'Smew 30'],
};

const CHANGED = 'name,price\nPintail,5\nEider,11\nWigeon,40\n';
const CHANGED_ROWS = ['Pintail 5', 'Eider 11', 'Wigeon 40'];

const field = (page: Page, name: string) => page.getByTestId(name);
const rows = (page: Page, { table }: Pick<Source, 'table'>) =>
  page.getByRole('list', { name: table }).getByRole('listitem');
const refresh = (page: Page, { table }: Pick<Source, 'table'>) =>
  page.getByRole('button', { name: `Refresh ${table}` }).click();
const changeOnServer = (page: Page, { path }: Source, body = CHANGED) =>
  page.route(`**${path}`, (route) =>
    route.fulfill({ contentType: 'text/csv', body }),
  );

/**
 * Has the server give `answers`, one after another, for what changed in `orders`: a file, or a
 * status. Notes since when the page asks.
 */
async function changeOrders(page: Page, ...answers: (string | number)[]) {
  const asked: (string | null)[] = [];
  await page.route('**/data/orders.csv?since=*', (route) => {
    asked.push(new URL(route.request().url()).searchParams.get('since'));
    const answer = answers.shift() ?? '';
    return route.fulfill(
      typeof answer === 'number'
        ? { status: answer }
        : { contentType: 'text/csv', body: answer },
    );
  });
  return asked;
}

async function refreshed(page: Page) {
  await expect(field(page, 'refreshing')).toHaveText('false');
  await expect(field(page, 'error')).toBeEmpty();
}

/** Waits until DuckDB has started, or says why it did not. */
async function started(page: Page) {
  await expect(field(page, 'status')).toHaveText(/ready|error/);
  await expect(field(page, 'error')).toBeEmpty();
}

async function open(page: Page, url = '/?refresh') {
  await page.goto(url);
  await started(page);
  for (const source of SOURCES)
    await expect(rows(page, source)).toHaveText(source.rows);
}

for (const source of SOURCES) {
  const other = source === PRICES ? STOCK : PRICES;

  test(`shows the new rows of ${source.by}, without a page reload`, async ({
    page,
  }) => {
    await open(page);
    let loads = 0;
    page.on('load', () => loads++);

    await changeOnServer(page, source);
    await refresh(page, source);
    await expect(rows(page, source)).toHaveText(CHANGED_ROWS);
    await refreshed(page);

    // Once more, with fewer rows than before.
    await changeOnServer(page, source, 'name,price\nScaup,1\n');
    await refresh(page, source);
    await expect(rows(page, source)).toHaveText(['Scaup 1']);
    await refreshed(page);

    await expect(rows(page, other)).toHaveText(other.rows);
    await expect(field(page, 'starts')).toHaveText('1');
    expect(loads).toBe(0);
  });

  test(`keeps the old rows when the server fails for ${source.by}, and refreshes on a second try`, async ({
    page,
  }) => {
    await open(page);
    const failing = `**${source.path}`;
    await page.route(failing, (route) => route.fulfill({ status: 503 }));
    await refresh(page, source);

    await expect(field(page, 'code')).toHaveText('refresh-failed');
    await expect(field(page, 'error')).toContainText(
      `The table "${source.table}" did not refresh`,
    );
    await expect(field(page, 'status')).toHaveText('ready');
    // Not only still on show: a new query finds them too.
    await page.getByLabel('Minimum price').fill('10');
    await expect(rows(page, source)).toHaveText([source.rows[1]]);
    await page.getByLabel('Minimum price').fill('0');
    await expect(rows(page, source)).toHaveText(source.rows);

    await page.unroute(failing);
    await changeOnServer(page, source);
    await refresh(page, source);
    await expect(rows(page, source)).toHaveText(CHANGED_ROWS);
    await refreshed(page);
    await expect(field(page, 'starts')).toHaveText('1');
  });

  // Not with page.route(), which turns the browser's HTTP cache off.
  for (const [behavior, headers] of [
    // As most static file servers: the browser then guesses how long the file stays fresh.
    [
      'sends only Last-Modified',
      { 'last-modified': 'Wed, 01 Jan 2020 00:00:00 GMT' },
    ],
    ['lets browsers cache the file', { 'cache-control': 'max-age=3600' }],
    ['has browsers check the file', { 'cache-control': 'no-cache' }],
  ] as const) {
    test(`gets the new file of ${source.by} from a server that ${behavior}`, async ({
      page,
      server,
    }) => {
      server.headers = headers;
      server.files.set(source.path, 'name,price\nOld,1\n');
      await page.goto(`${server.url}/?refresh`);
      await expect(rows(page, source)).toHaveText(['Old 1']);

      server.files.set(source.path, CHANGED);
      await refresh(page, source);
      await refreshed(page);
      await expect(rows(page, source)).toHaveText(CHANGED_ROWS);
    });
  }
}

test('answers queries on the old rows while fromHttp() downloads', async ({
  page,
}) => {
  await open(page);
  let release!: () => void;
  const released = new Promise<void>((resolve) => (release = resolve));
  await page.route(`**${STOCK.path}`, async (route) => {
    await released;
    await route.fulfill({ contentType: 'text/csv', body: CHANGED });
  });
  const requested = page.waitForRequest(`**${STOCK.path}`);
  await refresh(page, STOCK);
  await requested;

  await page.getByLabel('Minimum price').fill('10');
  await expect(rows(page, PRICES)).toHaveText(['Mallard 12.5']);
  await expect(rows(page, STOCK)).toHaveText(['Gadwall 20']);
  await expect(field(page, 'refreshing')).toHaveText('true');

  release();
  await expect(rows(page, STOCK)).toHaveText(['Eider 11', 'Wigeon 40']);
  await refreshed(page);
});

for (const source of SOURCES) {
  const other = source === PRICES ? STOCK : PRICES;

  test(`starts DuckDB again for a refresh of ${source.by} after the worker crashes`, async ({
    page,
  }) => {
    await open(page);
    // An error nothing in the worker catches, as when DuckDB itself crashes.
    await page.workers()[0].evaluate(() => {
      setTimeout(() => {
        throw new Error('crash');
      });
    });
    await expect(field(page, 'code')).toHaveText('worker-failed');

    await changeOnServer(page, source);
    await refresh(page, source);
    await expect(rows(page, source)).toHaveText(CHANGED_ROWS);
    await refreshed(page);
    await expect(field(page, 'status')).toHaveText('ready');
    await expect(field(page, 'starts')).toHaveText('2');
    // The new database has the other table too.
    await page.getByLabel('Minimum price').fill('12');
    await expect(rows(page, other)).toHaveText([other.rows[1]]);
    await expect(rows(page, source)).toHaveText(['Wigeon 40']);
    expect(page.workers()).toHaveLength(1);
  });
}

test('gets only the rows that changed, and merges them into the table', async ({
  page,
}) => {
  await open(page);
  await expect(rows(page, ORDERS)).toHaveText(ORDERS.rows);
  const asked = await changeOrders(
    page,
    'id,name,price,version,gone\n2,Eider,12,4,false\n4,Wigeon,40,5,false\n3,Smew,30,6,true\n',
    '',
    503,
    'id,name,price,version,gone\n1,Teal,8,7,false\n',
  );
  const changed = ['Teal 7.25', 'Eider 12', 'Wigeon 40'];

  await refresh(page, ORDERS);
  await expect(rows(page, ORDERS)).toHaveText(changed);
  await refreshed(page);
  // Nothing new.
  await refresh(page, ORDERS);
  await refreshed(page);
  await expect(rows(page, ORDERS)).toHaveText(changed);
  // The server fails, so the next time it asks for the same.
  await refresh(page, ORDERS);
  await expect(field(page, 'code')).toHaveText('refresh-failed');
  await expect(rows(page, ORDERS)).toHaveText(changed);
  await refresh(page, ORDERS);
  await expect(rows(page, ORDERS)).toHaveText([
    'Teal 8',
    'Eider 12',
    'Wigeon 40',
  ]);
  await refreshed(page);
  expect(asked).toEqual(['3', '6', '6', '6']);

  await page.getByRole('button', { name: 'Load all orders' }).click();
  await expect(rows(page, ORDERS)).toHaveText(ORDERS.rows);
  await refreshed(page);
  expect(asked).toHaveLength(4);
  await expect(field(page, 'starts')).toHaveText('1');
});

test('shows what a query with changes writes', async ({ page }) => {
  await open(page);
  await expect(rows(page, ORDERS)).toHaveText(ORDERS.rows);
  const halve = page.getByRole('button', { name: 'Halve' });
  await halve.click();
  await expect(rows(page, ORDERS)).toHaveText([
    'Teal 3.625',
    'Eider 5.5',
    'Smew 15',
  ]);
  await halve.click();
  await expect(rows(page, ORDERS)).toHaveText([
    'Teal 1.8125',
    'Eider 2.75',
    'Smew 7.5',
  ]);
});

test.describe('in OPFS', () => {
  // Before the test asks for its page, which starts a browser.
  test.beforeEach(() =>
    test.skip(
      !test.info().project.name.endsWith('duckdb2'),
      'opfs() needs DuckDB 2',
    ),
  );

  for (const source of SOURCES) {
    test(`keeps the new rows of ${source.by} after a page reload`, async ({
      pageOnDisk: page,
      browserName,
    }, { testId, retry }) => {
      // Each reload starts DuckDB again, which takes seconds on a slow machine.
      test.setTimeout(120_000);
      // A file for each test: in Playwright's WebKit, all profiles share one OPFS.
      const file = `${browserName}-${testId}-${retry}-${Date.now()}.db`;
      await open(page, `/?refresh&file=${file}`);
      await changeOnServer(page, source);
      await refresh(page, source);
      await expect(rows(page, source)).toHaveText(CHANGED_ROWS);
      await refreshed(page);

      // From the database, not from the server, which has the first file again.
      await page.unroute(`**${source.path}`);
      let downloads = 0;
      await page.route('**/data/*.csv', (route) => {
        downloads++;
        return route.continue();
      });
      // DuckDB-WASM loses what is only in its log at the second reload, so one is not enough.
      for (let visit = 0; visit < 3; visit++) {
        await page.reload();
        await started(page);
        await expect(rows(page, source)).toHaveText(CHANGED_ROWS);
      }
      expect(downloads).toBe(0);
    });
  }

  test('refreshes a table that is older than its maxAge on the next visit', async ({
    pageOnDisk: page,
    browserName,
  }, { testId, retry }) => {
    test.setTimeout(120_000);
    const file = `${browserName}-${testId}-${retry}-${Date.now()}.db`;
    const asked = await changeOrders(
      page,
      'id,name,price,version,gone\n2,Eider,12,4,false\n',
      503,
      'id,name,price,version,gone\n4,Wigeon,40,5,false\n',
    );
    await open(page, `/?refresh&maxAge=0&file=${file}`);
    await expect(rows(page, ORDERS)).toHaveText(ORDERS.rows);
    // It has just loaded.
    expect(asked).toEqual([]);

    const changed = ['Teal 7.25', 'Eider 12', 'Smew 30'];
    await page.reload();
    await expect(rows(page, ORDERS)).toHaveText(changed);
    // The server fails this time, which leaves the app as it was.
    await page.reload();
    await expect.poll(() => asked).toEqual(['3', '4']);
    await started(page);
    await expect(rows(page, ORDERS)).toHaveText(changed);
    await page.reload();
    await expect(rows(page, ORDERS)).toHaveText([...changed, 'Wigeon 40']);
    expect(asked).toEqual(['3', '4', '4']);

    // Not one that is young enough.
    await page.goto(`/?refresh&maxAge=3600000&file=${file}`);
    await started(page);
    await expect(rows(page, ORDERS)).toHaveText([...changed, 'Wigeon 40']);
    expect(asked).toHaveLength(3);
  });

  test('shows the new rows in all tabs that share the database', async ({
    pageOnDisk: page,
    browserName,
  }, { testId, retry }) => {
    test.setTimeout(120_000);
    const file = `${browserName}-${testId}-${retry}-${Date.now()}.db`;
    const url = `/?refresh&shared&file=${file}`;
    const other = await page.context().newPage();
    await open(page, url);
    await open(other, url);
    expect(other.workers()).toHaveLength(0);

    await changeOnServer(other, STOCK);
    await refresh(other, STOCK);
    for (const tab of [page, other])
      await expect(rows(tab, STOCK)).toHaveText(CHANGED_ROWS);

    // Each asks for what changed since any of them did.
    const [first, second] = [
      await changeOrders(
        page,
        'id,name,price,version,gone\n2,Eider,12,4,false\n',
      ),
      await changeOrders(
        other,
        'id,name,price,version,gone\n3,Smew,30,5,true\n',
      ),
    ];
    await refresh(page, ORDERS);
    for (const tab of [page, other])
      await expect(rows(tab, ORDERS)).toHaveText([
        'Teal 7.25',
        'Eider 12',
        'Smew 30',
      ]);
    await refresh(other, ORDERS);
    for (const tab of [page, other])
      await expect(rows(tab, ORDERS)).toHaveText(['Teal 7.25', 'Eider 12']);
    expect([first, second]).toEqual([['3'], ['4']]);
  });
});
