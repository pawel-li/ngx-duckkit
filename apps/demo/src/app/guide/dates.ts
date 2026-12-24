import { DatePipe } from '@angular/common';
import { Component, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { sqlResource } from 'ngx-duckkit';

@Component({
  selector: 'app-dates',
  imports: [DatePipe, FormsModule],
  template: `
    <label>
      Someone in
      <select [(ngModel)]="zone">
        <option value="-0800">Los Angeles</option>
        <option value="+0000">London</option>
        <option value="+0900">Tokyo</option>
      </select>
    </label>

    <!-- #region docs -->
    @for (row of rows.value(); track $index) {
      <ul>
        <li>
          Formatted in UTC
          <b>{{ row.ordered_on | date: 'mediumDate' : 'UTC' }}</b>
        </li>
        <li>
          Formatted in their own time zone
          <b>{{ row.ordered_on | date: 'mediumDate' : zone() }}</b>
        </li>
      </ul>
    }
    <!-- #endregion docs -->
  `,
})
export class Dates {
  readonly zone = signal('-0800');

  readonly rows = sqlResource<{ ordered_on: number }>(
    ({ sql }) => sql`SELECT DATE '2026-03-01' AS ordered_on`,
  );
}
