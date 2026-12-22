import { DecimalPipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { DuckDB } from 'ngx-duckkit';
import { startTime } from './demo/load-time';
import { OrdersExplorer } from './demo/orders-explorer';
import { SqlPlayground } from './demo/sql-playground';
import { TanStackOrders } from './demo/tanstack-orders';
import { CsvViewer } from './examples/csv-viewer';
import { Notes } from './examples/notes';
import { OrderSearch } from './examples/order-search';
import { RevenueByRegion } from './examples/revenue-by-region';
import { SqlEditor } from './examples/sql-editor';

@Component({
  selector: 'app-root',
  imports: [
    CsvViewer,
    DecimalPipe,
    Notes,
    OrderSearch,
    OrdersExplorer,
    RevenueByRegion,
    SqlEditor,
    SqlPlayground,
    TanStackOrders,
  ],
  templateUrl: './app.html',
  styleUrl: './app.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class App {
  protected readonly duckdb = inject(DuckDB);
  /** How long DuckDB took to start, shown so the demo's timings include the cold start. */
  protected readonly startTime = startTime();
}
