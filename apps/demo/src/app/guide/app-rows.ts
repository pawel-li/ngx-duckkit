import { DecimalPipe } from '@angular/common';
import { Component, signal } from '@angular/core';
import { sqlResource, tableResource } from 'ngx-duckkit';

interface Sighting {
  duck: string;
  count: number;
  day: Date;
}

interface Total {
  duck: string;
  days: number;
  average: number;
}

@Component({
  selector: 'app-app-rows',
  imports: [DecimalPipe],
  template: `
    <div>
      <button type="button" (click)="add('Teal')">
        I saw a teal
      </button>
      <button type="button" (click)="add('Smew')">
        I saw a smew
      </button>
    </div>

    <ul>
      @for (total of totals.value(); track total.duck) {
        <li>
          {{ total.duck }}: {{ total.average | number: '1.0-1' }} a
          day (days: {{ total.days }})
        </li>
      }
    </ul>
  `,
})
export class AppRows {
  // #region docs
  readonly sightings = signal<Sighting[]>([
    { duck: 'Teal', count: 12, day: new Date('2026-03-01') },
    { duck: 'Smew', count: 3, day: new Date('2026-03-01') },
    { duck: 'Teal', count: 7, day: new Date('2026-03-02') },
  ]);

  /** A table of the rows, for as long as this component lives. */
  readonly table = tableResource(() => this.sightings());

  readonly totals = sqlResource<Total>(
    ({ sql, chain }) => sql`
      SELECT duck, count(DISTINCT day) AS days, sum(count) / days AS average
      FROM ${chain(this.table)}
      GROUP BY duck
      ORDER BY duck`,
    // Shows the old totals until the new ones are here.
    { keepPrevious: true },
  );

  add(duck: string): void {
    const seen = { duck, count: 1, day: new Date('2026-03-03') };
    // A new array, so that the signal changes.
    this.sightings.update((sightings) => [...sightings, seen]);
  }
  // #endregion docs
}
