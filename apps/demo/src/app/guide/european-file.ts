import {
  ApplicationConfig,
  Component,
  Injectable,
  inject,
  signal,
} from '@angular/core';
import {
  DuckDBTableOptions,
  RejectedRows,
  fromHttp,
  provideDuckDB,
  sqlResource,
} from 'ngx-duckkit';

// #region docs
@Injectable({ providedIn: 'root' })
export class LeftOut {
  readonly sales = signal<RejectedRows | undefined>(undefined);
}

// A line of the file: 1;Łódź;1.234,50;31.12.2025
export const sales: DuckDBTableOptions = {
  source: fromHttp('/ngx-duckkit/data/sprzedaz.csv'),
  csv: {
    delim: ';',
    decimal_separator: ',',
    thousands: '.',
    dateformat: '%d.%m.%Y',
    encoding: 'windows-1250',
    types: { kwota: 'DECIMAL(10, 2)' },
    ignore_errors: true,
  },
  onRejectedRows: (rows) => inject(LeftOut).sales.set(rows),
};

export const appConfig: ApplicationConfig = {
  providers: [provideDuckDB({ tables: { sales } })],
};
// #endregion docs

interface Sale {
  city: string;
  amount: string;
  day: string;
}

@Component({
  selector: 'app-european-file',
  template: `
    <table>
      <tr>
        <th>City</th>
        <th>Amount</th>
        <th>Day</th>
      </tr>
      @for (sale of sales.value(); track sale.city) {
        <tr>
          <td>{{ sale.city }}</td>
          <td>{{ sale.amount }}</td>
          <td>{{ sale.day }}</td>
        </tr>
      }
    </table>
    @if (leftOut.sales(); as rows) {
      <p>Rows left out: {{ rows.count }}</p>
      <ul>
        @for (row of rows.first; track row.line) {
          <li>Line {{ row.line }}: {{ row.reason }}</li>
        }
      </ul>
    }
  `,
})
export class EuropeanFile {
  readonly leftOut = inject(LeftOut);
  readonly sales = sqlResource<Sale>(
    ({ sql }) => sql`
      SELECT miasto AS city, kwota::VARCHAR AS amount, "dzień"::VARCHAR AS day
      FROM sales ORDER BY id`,
  );
}
