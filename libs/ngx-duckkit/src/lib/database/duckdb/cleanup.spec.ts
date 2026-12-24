import { EnvironmentInjector, createEnvironmentInjector } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { KeptDuckDB, keepDuckDB } from '../../../testing/node-duckdb';
import { sql } from '../../core/sql/sql';
import { selfHostedBundles } from '../instantiate/instantiate';
import { DuckDB, provideDuckDB } from './duckdb';
import { DuckDBOptions } from './types';

// Some of the tests start a real DuckDB, which takes seconds on a busy machine.
vi.setConfig({ testTimeout: 30_000 });

describe('the worker that provideDuckDB() starts', () => {
  let kept: KeptDuckDB;
  /** Every worker that was started, in order, with how often it was ended. */
  let workers: { readonly ended: number }[];
  /** Holds back the answer to the start of DuckDB, as a slow download does. */
  let hold: boolean;
  /** Lets go of what `hold` held back. */
  let goOn: () => void;

  beforeAll(() => {
    kept = keepDuckDB();
  });

  afterAll(() => kept.end());

  beforeEach(async () => {
    await kept.reset();
    workers = [];
    hold = false;
    goOn = () => undefined;
    vi.stubGlobal(
      'Worker',
      class extends kept.Worker {
        ended = 0;

        constructor(url: string) {
          super(url);
          workers.push(this);
        }

        override postMessage(
          request: { messageId: number; type: string; data: unknown },
          transfer: ArrayBuffer[],
        ): void {
          const send = () => super.postMessage(request, transfer);
          if (hold && request.type === 'INSTANTIATE') goOn = send;
          else send();
        }

        override terminate(): void {
          this.ended++;
          super.terminate();
        }
      },
    );
  });

  afterEach(() => vi.unstubAllGlobals());

  /** What a route with `provideDuckDB()` in its providers has. */
  function openRoute(
    options: DuckDBOptions = {},
    parent = TestBed.inject(EnvironmentInjector),
  ): EnvironmentInjector {
    return createEnvironmentInjector(
      [provideDuckDB({ bundles: selfHostedBundles(), ...options })],
      parent,
    );
  }

  it('ends once with the injector, and no later query starts another', async () => {
    const route = openRoute();
    const duckdb = route.get(DuckDB);
    await expect(duckdb.query(sql`SELECT 1 AS a`)).resolves.toEqual([{ a: 1 }]);
    expect(workers).toMatchObject([{ ended: 0 }]);

    route.destroy();

    await vi.waitFor(() => expect(workers).toMatchObject([{ ended: 1 }]));
    await expect(duckdb.query(sql`SELECT 1`)).rejects.toMatchObject({
      code: 'destroyed',
    });
    await expect(duckdb.database()).rejects.toMatchObject({
      code: 'destroyed',
    });
    expect(workers).toMatchObject([{ ended: 1 }]);
  });

  it('is never started for an injector that nobody queries', () => {
    const route = openRoute();
    route.get(DuckDB);

    route.destroy();

    expect(workers).toEqual([]);
  });

  it('ends when the injector is destroyed while DuckDB downloads', async () => {
    hold = true;
    const init = vi.fn();
    const route = openRoute({ init });
    const pending = route.get(DuckDB).query(sql`SELECT 1`);
    const failed = expect(pending).rejects.toMatchObject({ code: 'destroyed' });
    await vi.waitFor(() => expect(workers).toHaveLength(1));

    route.destroy();
    await failed;
    goOn();

    await vi.waitFor(() => expect(workers).toMatchObject([{ ended: 1 }]));
    expect(init).not.toHaveBeenCalled();
  });

  it('ends when the injector is destroyed while init runs', async () => {
    const init = vi.fn(() => new Promise(() => undefined));
    const route = openRoute({ init });
    const pending = route.get(DuckDB).query(sql`SELECT 1`);
    const failed = expect(pending).rejects.toMatchObject({ code: 'destroyed' });
    await vi.waitFor(() => expect(init).toHaveBeenCalled());

    route.destroy();

    await failed;
    await vi.waitFor(() => expect(workers).toMatchObject([{ ended: 1 }]));
  });

  it('of a route ends alone, and that of the app goes on', async () => {
    const app = openRoute();
    const route = openRoute({}, app);
    await app.get(DuckDB).query(sql`SELECT 1`);
    await route.get(DuckDB).query(sql`SELECT 1`);
    expect(workers).toMatchObject([{ ended: 0 }, { ended: 0 }]);

    route.destroy();

    await vi.waitFor(() =>
      expect(workers).toMatchObject([{ ended: 0 }, { ended: 1 }]),
    );
    await expect(app.get(DuckDB).query(sql`SELECT 2 AS a`)).resolves.toEqual([
      { a: 2 },
    ]);

    app.destroy();
    await vi.waitFor(() =>
      expect(workers).toMatchObject([{ ended: 1 }, { ended: 1 }]),
    );
  });
});
