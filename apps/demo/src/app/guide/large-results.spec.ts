import { Type } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { DuckDB, sql } from 'ngx-duckkit';
import { provideDuckDBTesting } from 'ngx-duckkit/testing';
import { ORDER_COUNT, seedOrders } from '../demo/seed';
import { Arrow } from './arrow';
import { Columns } from './columns';
import { Pages } from './pages';
import { ValidateFirst } from './validate-first';

// The examples of "Large results", and the one of the columns, with the data of the docs.

vi.setConfig({ testTimeout: 30_000 });

async function open<T>(example: Type<T>) {
  const fixture = TestBed.createComponent(example);
  await fixture.whenStable();
  const page: HTMLElement = fixture.nativeElement;
  return {
    example: fixture.componentInstance,
    page,
    settle: () => fixture.whenStable(),
    text: () => page.textContent.replace(/\s+/g, ' ').trim(),
    press: async (name: string) => {
      const button = Array.from(
        page.querySelectorAll('button'),
      ).find((it) => it.textContent.trim() === name);
      expect(button?.disabled, name).toBe(false);
      button?.click();
      await fixture.whenStable();
    },
  };
}

describe('Large results', () => {
  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideDuckDBTesting({ init: seedOrders })],
    });
  });

  it('shows pages, each order once, and counts them', async () => {
    const { example, settle, text, press, page } =
      await open(Pages);
    const duckdb = TestBed.inject(DuckDB);
    const all = await duckdb.query<{ id: number }>(
      sql`SELECT id FROM orders WHERE region = 'EMEA' ORDER BY amount DESC, id`,
    );
    const ids = () => example.orders.value().map(({ id }) => id);
    const expected = (index: number) =>
      all.slice(index * 5, index * 5 + 5).map(({ id }) => id);
    const last = Math.ceil(all.length / 5) - 1;

    expect(ids()).toEqual(expected(0));
    expect(text()).toContain(
      `Page 1 of ${(last + 1).toLocaleString('en-US')}`,
    );
    await press('Next');
    expect(ids()).toEqual(expected(1));
    await press('Previous');
    expect(ids()).toEqual(expected(0));

    example.page.set(last);
    await settle();
    expect(ids()).toEqual(expected(last));
    const next = page.querySelector<HTMLButtonElement>(
      'button:last-of-type',
    );
    expect(next?.disabled).toBe(true);

    example.region.set('Mars');
    await settle();
    expect(ids()).toEqual([]);
    expect(text()).toContain('Page 1 of 1');
  });

  it('has the value of every order in a bar', async () => {
    const { example, settle, text, page } = await open(Arrow);
    expect(example.values.value()).toBeInstanceOf(Float64Array);
    expect(example.values.value()).toHaveLength(ORDER_COUNT);
    expect(text()).toContain('100,000 orders');
    expect(page.querySelectorAll('rect')).toHaveLength(40);

    example.bars.set(10);
    await settle();
    const [{ n }] = await TestBed.inject(DuckDB).query<{
      n: number;
    }>(
      sql`SELECT count(*) FILTER (quantity * amount BETWEEN 2250.01 AND 2500) /
            count(*) FILTER (quantity * amount <= 250) AS n FROM orders`,
    );
    const heights = example.heights();
    expect(heights).toHaveLength(10);
    expect(heights[9] / heights[0]).toBeCloseTo(n, 2);
  });

  it('gives all orders, of which it checks one', async () => {
    const { text } = await open(ValidateFirst);
    expect(text()).toMatch(
      /^100,000 orders, on average \$2\d\d\.\d\d$/,
    );
  });

  it('names the columns', async () => {
    const { text } = await open(Columns);
    expect(text()).toContain('idnumberordered_ondateregionstring');
  });
});
