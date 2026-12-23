import { CurrencyPipe } from '@angular/common';
import { Component, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { SqlTag, sqlResource } from 'ngx-duckkit';

interface Average {
  product: string;
  amount: number;
}

@Component({
  selector: 'app-keep-previous',
  imports: [CurrencyPipe, FormsModule],
  template: `
    <label>
      Region
      <select [(ngModel)]="region">
        <option>EMEA</option>
        <option>Americas</option>
        <option>APAC</option>
      </select>
    </label>

    <div>
      <section>
        <h3>Without it</h3>
        <ul>
          @for (row of flashing.value(); track row.product) {
            <li>
              {{ row.product }} <b>{{ row.amount | currency }}</b>
            </li>
          }
        </ul>
      </section>
      <section>
        <h3>With keepPrevious</h3>
        <ul [style.opacity]="steady.isLoading() ? 0.5 : 1">
          @for (row of steady.value(); track row.product) {
            <li>
              {{ row.product }} <b>{{ row.amount | currency }}</b>
            </li>
          }
        </ul>
      </section>
    </div>
  `,
})
export class KeepPrevious {
  // The range makes the query slow, so that you can see the wait.
  readonly #query = (sql: SqlTag) => sql`
    SELECT product, avg(amount) AS amount
    FROM orders, range(100)
    WHERE region = ${this.region()}
    GROUP BY product
    ORDER BY product`;

  // #region docs
  readonly region = signal('EMEA');

  readonly flashing = sqlResource<Average>(
    ({ sql }) => this.#query(sql),
    { defaultValue: [] },
  );

  readonly steady = sqlResource<Average>(
    ({ sql }) => this.#query(sql),
    { defaultValue: [], keepPrevious: true },
  );
  // #endregion docs
}
