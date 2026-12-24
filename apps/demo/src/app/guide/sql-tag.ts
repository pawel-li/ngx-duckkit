import { JsonPipe } from '@angular/common';
import { Component, computed, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { sql, sqlResource } from 'ngx-duckkit';

@Component({
  selector: 'app-sql-tag',
  imports: [FormsModule, JsonPipe],
  template: `
    <label>
      Region
      <input type="text" size="32" [(ngModel)]="region" />
    </label>

    <dl>
      <dt>text</dt>
      <dd>
        <code>{{ query().text }}</code>
      </dd>
      <dt>params</dt>
      <dd>
        <code>{{ query().params | json }}</code>
      </dd>
      <dt>orders found</dt>
      <dd>{{ found.value()?.[0]?.orders }}</dd>
    </dl>
  `,
})
export class SqlTagExample {
  // #region docs
  readonly region = signal(`EMEA'; DROP TABLE orders; --`);

  readonly query = computed(
    () => sql`
      SELECT count(*) AS orders
      FROM orders
      WHERE region = ${this.region()}`,
  );

  readonly found = sqlResource<{ orders: number }>(
    () => this.query(),
    { keepPrevious: true },
  );
  // #endregion docs
}
