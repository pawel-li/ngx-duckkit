import { Component, EnvironmentProviders } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  DuckDB,
  provideDuckDB,
  selfHostedBundles,
  sql,
  sqlResource,
} from 'ngx-duckkit';
import { takeEngine } from './engine';
import { provideDuckDBStub } from './provide-duckdb-stub';
import { provideDuckDBTesting } from './provide-duckdb-testing';
import { DuckDBTestingController } from './testing-controller';

// Some of these start DuckDB, which takes seconds on a busy machine.
vi.setConfig({ testTimeout: 30_000 });

@Component({
  selector: 'lib-one',
  template: `{{ one.hasValue() ? one.value()[0].one : one.error()?.message }}`,
})
class One {
  readonly one = sqlResource<{ one: number }>(sql`SELECT 1 AS one`);
}

/** Notes each use of a worker, of WebAssembly, of the network and of what only Node has. */
async function watch(): Promise<Set<string>> {
  // Test files share a process. An engine that an earlier one left would start nothing to see here.
  await takeEngine();
  const used = new Set<string>();
  // jsdom has no `Worker`. A browser has, and nothing may start one there either.
  vi.stubGlobal(
    'Worker',
    class {
      constructor() {
        used.add('Worker');
      }
    },
  );
  vi.stubGlobal(
    'WebAssembly',
    new Proxy(WebAssembly, {
      get(target, name) {
        used.add('WebAssembly');
        return Reflect.get(target, name);
      },
    }),
  );
  vi.stubGlobal('fetch', async () => {
    used.add('fetch');
    throw new Error('No network');
  });
  const { getBuiltinModule } = process;
  vi.spyOn(process, 'getBuiltinModule').mockImplementation((id: string) => {
    used.add('Node');
    return getBuiltinModule(id);
  });
  return used;
}

function create(provider: EnvironmentProviders) {
  TestBed.configureTestingModule({ providers: [provider] });
  const fixture = TestBed.createComponent(One);
  TestBed.tick();
  return fixture;
}

describe('what a component test starts', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('is nothing with provideDuckDBStub()', async () => {
    expect(navigator.userAgent).toContain('jsdom');
    const used = await watch();
    const fixture = create(provideDuckDBStub());
    const { nativeElement, componentInstance } = fixture;
    const stub = TestBed.inject(DuckDBTestingController);
    stub.expectOne('SELECT 1').flush([{ one: 1 }]);
    await fixture.whenStable();
    expect(nativeElement.textContent).toBe('1');

    componentInstance.one.reload();
    TestBed.tick();
    stub.expectOne('SELECT 1').error('IO Error: no');
    await fixture.whenStable();
    expect(nativeElement.textContent).toBe('IO Error: no');

    componentInstance.one.reload();
    TestBed.tick();
    stub.failWorker();
    await fixture.whenStable();
    expect(nativeElement.textContent).toContain('worker failed');

    const duckdb = TestBed.inject(DuckDB);
    const refreshed = duckdb.refresh('ones');
    stub.expectRefresh('ones').flush();
    await refreshed;
    const file = duckdb.toFile(sql`SELECT 1`, 'one.csv');
    stub.expectOne('SELECT 1').flush('1');
    await file;
    await expect(duckdb.database()).rejects.toThrow('provideDuckDBTesting()');
    await expect(duckdb.connection()).rejects.toThrow('provideDuckDBTesting()');
    TestBed.resetTestingModule();

    expect([...used]).toEqual([]);
  });

  // The same component, to show that `watch()` sees it.
  it('is DuckDB in Node with provideDuckDBTesting()', async () => {
    const used = await watch();
    const fixture = create(provideDuckDBTesting());
    await fixture.whenStable();
    expect(fixture.nativeElement.textContent).toBe('1');
    expect([...used].sort()).toEqual(['Node', 'WebAssembly']);
  });

  it('is a worker with provideDuckDB()', async () => {
    const used = await watch();
    const fixture = create(provideDuckDB({ bundles: selfHostedBundles() }));
    await fixture.whenStable();
    // DuckDB-WASM looks only once at what WebAssembly can do, which may have been before this.
    expect(used).toContain('Worker');
  });
});
