import { DecimalPipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { DuckDB } from 'ngx-duckkit';
import { startTime } from './demo/load-time';
import { OrdersExplorer } from './demo/orders-explorer';
import { SqlPlayground } from './demo/sql-playground';
import { TanStackOrders } from './demo/tanstack-orders';
import * as snippets from './snippets';

@Component({
  selector: 'app-root',
  imports: [DecimalPipe, OrdersExplorer, SqlPlayground, TanStackOrders],
  templateUrl: './app.html',
  styleUrl: './app.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class App {
  protected readonly duckdb = inject(DuckDB);
  protected readonly snippets = snippets;
  /** How long DuckDB took to start, shown so the demo's timings include the cold start. */
  protected readonly startTime = startTime();
}
