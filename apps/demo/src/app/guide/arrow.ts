import { DecimalPipe } from '@angular/common';
import {
  Component,
  computed,
  inject,
  resource,
  signal,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { DuckDB, sql } from 'ngx-duckkit';

@Component({
  selector: 'app-arrow',
  imports: [DecimalPipe, FormsModule],
  template: `
    <label>
      {{ bars() }} bars
      <input type="range" min="10" max="100" [(ngModel)]="bars" />
    </label>

    <svg
      role="img"
      aria-label="How many orders have which value"
      width="100%"
      height="160"
      preserveAspectRatio="none"
      [attr.viewBox]="'0 0 ' + bars() + ' 1'"
    >
      @for (height of heights(); track $index) {
        <rect
          fill="currentColor"
          width="0.8"
          [attr.x]="$index"
          [attr.y]="1 - height"
          [attr.height]="height"
        />
      }
    </svg>
    <p>
      <b>{{ values.value().length | number }}</b> orders, from $0 to
      $2,500
    </p>
  `,
})
export class Arrow {
  // #region docs
  readonly #duckdb = inject(DuckDB);
  readonly bars = signal(40);

  // One number for each of the 100,000 orders, and no objects.
  readonly values = resource({
    defaultValue: new Float64Array(),
    loader: async ({ abortSignal }) => {
      const table = await this.#duckdb.queryArrow(
        sql`SELECT (quantity * amount)::DOUBLE AS value FROM orders`,
        { signal: abortSignal },
      );
      return table.getChild('value')?.toArray() as Float64Array;
    },
  });

  // Counts them again for each move of the slider, with no query.
  readonly heights = computed(() => {
    const counts = new Array<number>(this.bars()).fill(0);
    for (const value of this.values.value())
      counts[Math.floor((value / 2500.01) * counts.length)]++;
    const highest = Math.max(1, ...counts);
    return counts.map((count) => count / highest);
  });
  // #endregion docs
}
