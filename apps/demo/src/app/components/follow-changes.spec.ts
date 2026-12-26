import {
  ApplicationRef,
  EnvironmentInjector,
  createEnvironmentInjector,
  runInInjectionContext,
} from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  DatabaseTabs,
  KeptDuckDB,
  fakeBrowser,
  keepDuckDB,
} from '@ngx-duckkit/testing';
import {
  DuckDBInitContext,
  provideDuckDB,
  selfHostedBundles,
  sqlResource,
} from 'ngx-duckkit';
import { databaseSchema } from 'ngx-duckkit-schema-tree';
import { sqlRunner } from 'ngx-duckkit-sql-editor';
import { fileImports } from 'ngx-duckkit-upload';
import { provideDuckDBTesting } from 'ngx-duckkit/testing';

// No package may import another one, so what they do together is tested here.
describe('The SQL editor, the upload, the schema tree and sqlResource()', () => {
  let kept: KeptDuckDB;
  beforeAll(() => {
    kept = keepDuckDB();
  });
  afterAll(() => kept.end());

  let browser: ReturnType<typeof fakeBrowser>;
  let pages: EnvironmentInjector[];
  beforeEach(async () => {
    await kept.reset();
    browser = fakeBrowser();
    pages = [];
    vi.stubGlobal('Worker', kept.Worker);
  });
  afterEach(() => {
    for (const page of pages) page.destroy();
    vi.unstubAllGlobals();
  });

  const settled = () => TestBed.inject(ApplicationRef).whenStable();
  const until = (check: () => void) => vi.waitFor(check, 20_000);

  const init = ({ connection }: DuckDBInitContext) =>
    connection.query(
      'CREATE TABLE IF NOT EXISTS ducks (name VARCHAR)',
    );
  /** A database that the tabs share. */
  const shared = () =>
    provideDuckDB({
      bundles: selfHostedBundles(),
      storage: {
        open: async () => undefined,
        tabs: new DatabaseTabs('app.db', browser.openTab()),
      },
      init,
    });

  /** Opens the app in a tab. */
  function openTab(provider = shared()) {
    const page = createEnvironmentInjector(
      [provider],
      TestBed.inject(EnvironmentInjector),
    );
    pages.push(page);
    return runInInjectionContext(page, () => {
      const schema = databaseSchema();
      const ducks = sqlResource.scalar<number>(
        ({ sql, table }) =>
          sql`SELECT count(*) FROM ${table('ducks')}`,
      );
      return {
        runner: sqlRunner(),
        imports: fileImports(),
        ducks: () => (ducks.hasValue() ? ducks.value() : undefined),
        tables: () =>
          schema
            .nodes()[0]
            ?.children[0].children.map(({ name }) => name),
      };
    });
  }

  it('follow what a text writes, creates and drops', async () => {
    const { runner, ducks, tables } = openTab();
    await settled();
    expect([ducks(), tables()]).toEqual([0, ['ducks']]);

    runner.run(`
      INSERT INTO ducks VALUES ('Teal'); INSERT INTO ducks VALUES ('Smew');
      CREATE TABLE ponds (name VARCHAR)`);
    await settled();
    expect([ducks(), tables()]).toEqual([2, ['ducks', 'ponds']]);

    runner.run('DROP TABLE ponds');
    await settled();
    expect(tables()).toEqual(['ducks']);
  });

  it('follow a transaction once it is kept, and not when it is undone', async () => {
    const { runner, ducks, tables } = openTab();
    await settled();
    const write = `BEGIN; INSERT INTO ducks VALUES ('Teal'); CREATE TABLE ponds (i INTEGER)`;
    runner.run(`${write}; ROLLBACK`);
    await settled();
    expect(runner.error()).toBeUndefined();
    expect([ducks(), tables()]).toEqual([0, ['ducks']]);

    runner.run(`${write}; COMMIT`);
    await settled();
    expect([ducks(), tables()]).toEqual([1, ['ducks', 'ponds']]);
  });

  it('follow an upload', async () => {
    // A thread of Node cannot read a File, as a worker of the browser does.
    const { imports, tables } = openTab(
      provideDuckDBTesting({ init }),
    );
    await settled();
    const [done] = await imports.add([
      new File(['id\n1\n'], 'ponds.csv'),
    ]);
    expect(done).toMatchObject({ status: 'done' });
    await settled();
    expect(tables()).toEqual(['ducks', 'ponds']);
  });

  it('follow the editor of another tab, also when its text starts DuckDB there', async () => {
    const here = openTab();
    await settled();
    expect([here.ducks(), here.tables()]).toEqual([0, ['ducks']]);

    const there = openTab();
    there.runner.run(
      `INSERT INTO ducks VALUES ('Teal'); CREATE TABLE ponds (i INTEGER)`,
    );
    for (const tab of [here, there])
      await until(() =>
        expect([tab.ducks(), tab.tables()]).toEqual([
          1,
          ['ducks', 'ponds'],
        ]),
      );
  });
});
