import { JsonPipe } from '@angular/common';
import { Component, computed } from '@angular/core';
import { sqlResource } from 'ngx-duckkit';

@Component({
  selector: 'app-types',
  imports: [JsonPipe],
  template: `
    <table>
      <tr>
        <th>DuckDB</th>
        <th>JavaScript</th>
        <th>Value</th>
      </tr>
      @for (value of values(); track value.name) {
        <tr>
          <td>{{ value.name }}</td>
          <td>{{ value.type }}</td>
          <td>
            <code>{{ value.value | json }}</code>
          </td>
        </tr>
      }
    </table>
  `,
})
export class Types {
  // #region docs
  readonly rows = sqlResource(
    ({ sql }) => sql`
      SELECT
        42 AS "INTEGER",
        12.5::DECIMAL(5, 2) AS "DECIMAL",
        DATE '2026-03-01' AS "DATE",
        TIMESTAMP '2026-03-01 09:30:00' AS "TIMESTAMP",
        TIME '09:30:00' AS "TIME",
        'Teal' AS "VARCHAR",
        true AS "BOOLEAN",
        [1, 2, 3] AS "LIST",
        {'name': 'Teal', 'legs': 2} AS "STRUCT",
        NULL AS "NULL"`,
  );
  // #endregion docs

  readonly values = computed(() =>
    Object.entries(this.rows.value()?.[0] ?? {}).map(
      ([name, value]) => ({
        name,
        value,
        type: Array.isArray(value)
          ? 'array'
          : value === null
            ? 'null'
            : typeof value,
      }),
    ),
  );
}
