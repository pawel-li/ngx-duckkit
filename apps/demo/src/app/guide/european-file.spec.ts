import { provideHttpClient } from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting,
} from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideDuckDBTesting } from 'ngx-duckkit/testing';
import { EuropeanFile, sales } from './european-file';

/** The text as a file in Windows-1250, with the letters that it has here. */
function windows1250(text: string): ArrayBuffer {
  const letters = new Map([
    ['Ł', 0xa3],
    ['ó', 0xf3],
    ['ź', 0x9f],
    ['ń', 0xf1],
  ]);
  const buffer = new ArrayBuffer(text.length);
  new Uint8Array(buffer).set(
    Array.from(
      text,
      (char) => letters.get(char) ?? char.charCodeAt(0),
    ),
  );
  return buffer;
}

it('reads a European file, and says which row it left out', async () => {
  TestBed.configureTestingModule({
    providers: [
      provideHttpClient(),
      provideHttpClientTesting(),
      provideDuckDBTesting({ tables: { sales } }),
    ],
  });
  const fixture = TestBed.createComponent(EuropeanFile);
  const http = TestBed.inject(HttpTestingController);
  // The request goes out once DuckDB has started.
  const request = await vi.waitFor(
    () => http.expectOne('/ngx-duckkit/data/sprzedaz.csv'),
    30_000,
  );
  request.flush(
    windows1250(
      'id;miasto;kwota;dzień\n1;Łódź;1.234,50;31.12.2025\n2;Hel;brak;02.01.2026\n',
    ),
  );
  await fixture.whenStable();

  const page: HTMLElement = fixture.nativeElement;
  const cells = Array.from(page.querySelectorAll('td'));
  expect(cells.map((cell) => cell.textContent)).toEqual([
    'Łódź',
    '1234.50',
    '2025-12-31',
  ]);
  expect(page.textContent).toContain('Rows left out: 1');
  expect(page.querySelector('li')?.textContent).toMatch(
    /^Line 3: .*"brak"/,
  );
});
