import { DecimalPipe } from '@angular/common';
import {
  ApplicationConfig,
  Component,
  inject,
} from '@angular/core';
import { DuckDB, provideDuckDB } from 'ngx-duckkit';

// One of its own, which has not started yet.
export const appConfig: ApplicationConfig = {
  providers: [provideDuckDB()],
};

@Component({
  selector: 'app-show-download',
  imports: [DecimalPipe],
  template: `
    @if (duckdb.status() === 'ready') {
      <p>DuckDB is ready</p>
    } @else if (duckdb.status() !== 'loading') {
      <div>
        <button type="button" (click)="start()">
          Start DuckDB
        </button>
      </div>
    }

    <!-- #region docs -->
    @if (duckdb.status() === 'loading') {
      <p>
        Loading DuckDB…
        @if (duckdb.download(); as download) {
          @if (download.total; as total) {
            <progress
              aria-label="Loading DuckDB"
              [max]="total"
              [value]="download.loaded"
            ></progress>
          } @else {
            {{ download.loaded / 1e6 | number: '1.0-0' }} MB
          }
        }
      </p>
    }
    <!-- #endregion docs -->
  `,
})
export class ShowDownload {
  readonly duckdb = inject(DuckDB);

  start() {
    // When it fails, the status says so, and why is in error().
    this.duckdb.database().catch(() => undefined);
  }
}
