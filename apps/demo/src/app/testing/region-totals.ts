import { Component, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { sqlResource } from 'ngx-duckkit';

@Component({
  selector: 'app-region-totals',
  imports: [FormsModule],
  template: `
    <label>
      Amount at least {{ minAmount() }}
      <input type="range" max="490" [(ngModel)]="minAmount" />
    </label>

    <ul>
      @for (row of totals.value(); track row.region) {
        <li>{{ row.region }}: {{ row.total }}</li>
      } @empty {
        <li>No orders</li>
      }
    </ul>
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
    { keepPrevious: true },
  );
}
