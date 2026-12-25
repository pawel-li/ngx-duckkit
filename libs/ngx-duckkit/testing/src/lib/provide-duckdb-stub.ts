import { EnvironmentProviders, makeEnvironmentProviders } from '@angular/core';
import { DuckDB } from 'ngx-duckkit';
import { DuckDBStub } from './duckdb-stub';
import { DuckDBTestingController } from './testing-controller';

/**
 * Provides a stand-in for `DuckDB` that runs no SQL: each query waits until the test answers it, with
 * rows or with an error. It is for tests of what a component shows, also while it loads and when a
 * query fails. No WebAssembly and no Web Worker starts, so it needs neither Node nor a browser.
 *
 * Use it in place of `provideDuckDB()`, or after it. `DuckDBTestingController` gives you the queries.
 *
 * It knows nothing of DuckDB:
 *
 * - A mistake in the SQL passes. `provideDuckDBTesting()` runs the SQL, and finds it.
 * - It has no `tables` and no `init`. `refresh()` takes any name.
 * - `toFile()` takes any name too, and its file has no MIME type.
 * - Queries wait side by side, to be answered in any order. DuckDB runs one at a time.
 * - `DuckDB.status()` is `loading` until the first answer, and not only while DuckDB starts.
 * - `DuckDB.download()` is `undefined`, unless the test sets it with `setDownload()`.
 * - `DuckDB.database()`, `DuckDB.connection()`, `tableResource()` and the queries of the SQL editor
 *   reject.
 *
 * @example
 * ```ts
 * TestBed.configureTestingModule({ providers: [provideDuckDBStub()] });
 * const fixture = TestBed.createComponent(Orders);
 * TestBed.tick(); // Now its queries run.
 *
 * TestBed.inject(DuckDBTestingController)
 *   .expectOne('FROM orders')
 *   .flush([{ id: 1, amount: 250 }]);
 * await fixture.whenStable();
 * ```
 */
export function provideDuckDBStub(): EnvironmentProviders {
  return makeEnvironmentProviders([
    DuckDBStub,
    { provide: DuckDB, useExisting: DuckDBStub },
    { provide: DuckDBTestingController, useExisting: DuckDBStub },
  ]);
}
