import { Component, signal } from '@angular/core';
import { sqlResource } from 'ngx-duckkit';

@Component({
  selector: 'app-region-totals',
  template: `
    @for (row of totals.value(); track row.region) {
      <li>{{ row.region }}: {{ row.total }}</li>
    } @empty {
      <p>No orders</p>
    }
  `,
})
export class RegionTotals {
  readonly minAmount = signal(0);
  readonly totals = sqlResource<{ region: string; total: number }>(
    ({ sql }) => sql`
      SELECT region, sum(amount)::INT AS total
      FROM orders
      WHERE amount >= ${this.minAmount()}
      GROUP BY region
      ORDER BY total DESC`,
  );
}
