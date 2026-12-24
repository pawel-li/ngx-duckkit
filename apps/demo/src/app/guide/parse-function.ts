import { Component } from '@angular/core';
import { sqlResource } from 'ngx-duckkit';

@Component({
  selector: 'app-parse-function',
  template: `
    <label>
      Product
      <select>
        @for (product of products.value(); track product) {
          <option>{{ product }}</option>
        }
      </select>
    </label>
  `,
})
export class ParseFunction {
  // #region docs
  // A list of strings, and not of rows.
  readonly products = sqlResource(
    ({ sql }) =>
      sql`SELECT DISTINCT product FROM orders ORDER BY product`,
    (row) => String(row['product']),
  );
  // #endregion docs
}
