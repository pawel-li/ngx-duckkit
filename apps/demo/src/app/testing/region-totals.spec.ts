import { TestBed } from '@angular/core/testing';
import { provideDuckDBTesting } from 'ngx-duckkit/testing';
import { RegionTotals } from './region-totals';

describe('RegionTotals', () => {
  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        provideDuckDBTesting({
          init: ({ connection }) =>
            connection.query(`
              CREATE TABLE orders AS FROM (VALUES
                ('EMEA', 100), ('EMEA', 40), ('APAC', 90)
              ) t(region, amount)`),
        }),
      ],
    });
  });

  it('adds up the orders of each region', async () => {
    const fixture = TestBed.createComponent(RegionTotals);
    await fixture.whenStable();

    expect(fixture.componentInstance.totals.value()).toEqual([
      { region: 'EMEA', total: 140 },
      { region: 'APAC', total: 90 },
    ]);
    expect(fixture.nativeElement.textContent).toContain(
      'EMEA: 140',
    );
  });

  it('leaves out small orders', async () => {
    const fixture = TestBed.createComponent(RegionTotals);
    fixture.componentInstance.minAmount.set(95);
    await fixture.whenStable();

    expect(fixture.nativeElement.textContent).toContain(
      'EMEA: 100',
    );
    expect(fixture.nativeElement.textContent).not.toContain('APAC');
  });
});
