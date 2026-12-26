import {
  CurrencyPipe,
  DatePipe,
  DecimalPipe,
  formatDate,
  PercentPipe,
} from '@angular/common';
import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { nodeDuckDB, startBlockingDuckDB } from '../../../testing/node-duckdb';
import type { BigIntMode } from '../../core/rows/types';
import { sql } from '../../core/sql/sql';
import { DuckDB, provideDuckDB } from '../../database/duckdb/duckdb';
import { sqlResource } from './sql-resource';

// The tests start a real DuckDB, which takes seconds on a busy machine.
vi.setConfig({ testTimeout: 30_000 });

/*
 * What an app does with rows: Angular's pipes and JSON.stringify(), on the types that
 * SQL gives without one asking for them.
 */

// count(*) is a BIGINT, the sum of an INTEGER or a BIGINT a HUGEINT, and avg() a DOUBLE.
const summary = sql`
  SELECT count(*) AS orders, sum(quantity) AS units, sum(cents) AS cents,
    avg(quantity) AS average, sum(price) AS total, max(price) AS largest,
    avg(discount) AS discount, max(day) AS day, max(placed) AS placed,
    max(paid) AS paid
  FROM orders`;

@Component({
  imports: [CurrencyPipe, DatePipe, DecimalPipe, PercentPipe],
  template: `@for (row of rows.value(); track $index) {
    <p>{{ row.orders | number }}</p>
    <p>{{ row.units | number }}</p>
    <p>{{ row.cents | number }}</p>
    <p>{{ row.average | number: '1.2-2' }}</p>
    <p>{{ row.total | currency }}</p>
    <p>{{ row.largest | currency }}</p>
    <p>{{ row.discount | percent }}</p>
    <p>{{ row.day | date: 'mediumDate' : 'UTC' }}</p>
    <p>{{ row.placed | date: 'medium' : 'UTC' }}</p>
    <p>{{ row.paid | date: 'medium' : '+0100' }}</p>
  }`,
})
class Summary {
  readonly rows = sqlResource<{
    orders: number;
    units: number;
    cents: number;
    average: number;
    total: number;
    largest: number;
    discount: number;
    day: number;
    placed: number;
    paid: number;
  }>(summary);
}

async function setup(bigint?: BigIntMode) {
  const blocking = await startBlockingDuckDB();
  blocking.connect().query(`
    CREATE TABLE orders (quantity INTEGER, cents BIGINT, price DECIMAL(10,2),
      discount DOUBLE, day DATE, placed TIMESTAMP, paid TIMESTAMPTZ);
    INSERT INTO orders VALUES
      (1000, 120050, 1200.50, 0.1, '2026-03-01', '2026-03-01 09:30:00', '2026-03-01 10:00:00+01'),
      (2001, 3450, 34.50, 0.2, '2026-02-01', '2026-02-01 00:00:00', '2026-02-01 00:00:00+00')`);
  const { db } = nodeDuckDB(blocking);
  TestBed.configureTestingModule({
    providers: [provideDuckDB({ instantiate: async () => db, bigint })],
  });
  return TestBed.inject(DuckDB);
}

describe('rows in an Angular app', () => {
  it('come from the types that the spec is about', async () => {
    const duckdb = await setup();
    const rows = await duckdb.query<{ column_type: string }>(
      sql`DESCRIBE ${summary}`,
    );

    expect(rows.map((row) => row.column_type)).toEqual([
      'BIGINT',
      'HUGEINT',
      'HUGEINT',
      'DOUBLE',
      'DECIMAL(38,2)',
      'DECIMAL(10,2)',
      'DOUBLE',
      'DATE',
      'TIMESTAMP',
      'TIMESTAMP WITH TIME ZONE',
    ]);
  });

  it('go into CurrencyPipe, DecimalPipe, PercentPipe and DatePipe as they are', async () => {
    await setup();
    const fixture = TestBed.createComponent(Summary);
    await fixture.whenStable();

    const texts = Array.from(
      (fixture.nativeElement as HTMLElement).querySelectorAll('p'),
      // DatePipe puts a narrow space before AM in some versions of the locale data.
      (p) => p.textContent?.replace(/\s/g, ' '),
    );
    expect(texts).toEqual([
      '2',
      '3,001',
      '123,500',
      '1,500.50',
      '$1,235.00',
      '$1,200.50',
      '15%',
      'Mar 1, 2026',
      'Mar 1, 2026, 9:30:00 AM',
      'Mar 1, 2026, 10:00:00 AM',
    ]);
  });

  it('go through JSON.stringify() and back unchanged', async () => {
    const duckdb = await setup();
    const rows = await duckdb.query(summary);

    expect(JSON.parse(JSON.stringify(rows))).toEqual(rows);
  });

  it('give the text of a JSON column, to parse', async () => {
    const duckdb = await setup();

    // DuckDB downloads its JSON reader the first time, as in a browser.
    await expect(
      duckdb.query(sql`SELECT '{"a": 1}'::JSON AS v, ['[2]'::JSON] AS list`),
    ).resolves.toEqual([{ v: '{"a": 1}', list: ['[2]'] }]);
  });

  describe("with bigint: 'bigint'", () => {
    const bigintsOf = (row: object) =>
      Object.entries(row)
        .filter(([, value]) => typeof value === 'bigint')
        .map(([name]) => name);

    it('give a bigint for count(*) and sums of integers, which JSON and the number pipes refuse', async () => {
      const duckdb = await setup('bigint');
      const [row] = await duckdb.query<Record<string, unknown>>(summary);

      // However small. avg(), DECIMAL, dates and timestamps stay numbers.
      expect(bigintsOf(row)).toEqual(['orders', 'units', 'cents']);
      expect(() => JSON.stringify(row)).toThrow(TypeError);
      for (const name of bigintsOf(row)) {
        const value = row[name] as number;
        expect(() => new DecimalPipe('en-US').transform(value)).toThrow(
          /is not a number/,
        );
        expect(() => new CurrencyPipe('en-US').transform(value)).toThrow(
          /is not a number/,
        );
        expect(() => new PercentPipe('en-US').transform(value)).toThrow(
          /is not a number/,
        );
      }
    });

    it('give one for every 64-bit column, also inside lists and structs', async () => {
      const duckdb = await setup('bigint');
      const [row] = await duckdb.query(sql`
        SELECT 1::BIGINT AS a, 1::UBIGINT AS b, 1::HUGEINT AS c, 1::UHUGEINT AS d,
          1::DECIMAL(9,0) AS e, 1::INTEGER AS f, 1::UINTEGER AS g`);
      expect(bigintsOf(row)).toEqual(['a', 'b', 'c', 'd', 'e']);

      for (const nested of [
        sql`SELECT [1::BIGINT] AS v`,
        sql`SELECT {'n': 1::BIGINT} AS v`,
      ]) {
        const rows = await duckdb.query(nested);
        expect(() => JSON.stringify(rows)).toThrow(TypeError);
      }
    });

    it('can be cast in SQL, as the docs say', async () => {
      const duckdb = await setup('bigint');
      const rows = await duckdb.query<{ orders: number; id: string }>(
        sql`SELECT count(*)::INTEGER AS orders, 9007199254740993::VARCHAR AS id FROM orders`,
      );

      expect(JSON.parse(JSON.stringify(rows))).toEqual([
        { orders: 2, id: '9007199254740993' },
      ]);
      expect(new DecimalPipe('en-US').transform(rows[0].orders)).toBe('2');
    });
  });
});

describe('DATE and TIMESTAMP in time zones', () => {
  // Node reads TZ again each time it is set, and Vitest runs a spec file in a process of its own.
  const zoneHere = process.env['TZ'];
  const offsetHere = new Date(2026, 0, 1).getTimezoneOffset();
  afterEach(() => void vi.unstubAllEnvs());

  const day = (value: number) => formatDate(value, 'y-MM-dd', 'en-US', 'UTC');
  const intlDay = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'UTC',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });

  it.each([
    // The offset in minutes on 2026-01-01, to see that the zone is in use. The clocks change on
    // some of the days below: at midnight in Havana, so that the day has none.
    ['America/Los_Angeles', 480],
    ['America/Havana', 300],
    ['Europe/Warsaw', -60],
    ['Asia/Tokyo', -540],
    ['Pacific/Kiritimati', -840],
  ])('give the same day and time in UTC in %s', async (zone, offset) => {
    const duckdb = await setup();
    vi.stubEnv('TZ', zone);
    expect(new Date(2026, 0, 1).getTimezoneOffset()).toBe(offset);
    const read = async (date: string) => {
      const [row] = await duckdb.query<{ d: number; t: number; tz: number }>(
        sql`SELECT ${date}::DATE AS d, (${date} || ' 02:30:00')::TIMESTAMP AS t,
          (${date} || ' 02:30:00+00')::TIMESTAMPTZ AS tz`,
      );
      expect(new Date(row.d).toISOString()).toBe(`${date}T00:00:00.000Z`);
      expect(new Date(row.t).toISOString()).toBe(`${date}T02:30:00.000Z`);
      expect(row.tz).toBe(row.t);
      return row.d;
    };

    for (const date of [
      '2026-03-01',
      '2026-03-08',
      '2026-03-29',
      '2026-10-25',
      '2026-11-01',
      '1969-12-31',
      '1930-01-01',
    ])
      expect(day(await read(date))).toBe(date);

    // Long ago zones were seconds off a whole minute, which DatePipe does not get right, so
    // the guide gives other ways.
    for (const date of ['1900-01-01', '0001-01-01']) {
      expect(intlDay.format(await read(date))).toContain(date.slice(-5));
      const [{ text }] = await duckdb.query<{ text: string }>(
        sql`SELECT ${date}::DATE::VARCHAR AS text`,
      );
      expect(text).toBe(date);
    }
  });

  it('leave the TZ of the machine as it was', () => {
    expect(process.env['TZ']).toBe(zoneHere);
    expect(new Date(2026, 0, 1).getTimezoneOffset()).toBe(offsetHere);
  });
});
