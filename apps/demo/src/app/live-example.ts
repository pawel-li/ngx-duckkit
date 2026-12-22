import { DecimalPipe, NgComponentOutlet } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  Type,
  inject,
  input,
} from '@angular/core';
import { DuckDB } from 'ngx-duckkit';
import { startTime } from './demo/load-time';

/** An example on a docs page, with a notice above it while DuckDB starts. */
@Component({
  selector: 'app-live-example',
  imports: [DecimalPipe, NgComponentOutlet],
  template: `
    @switch (duckdb.status()) {
      @case ('loading') {
        <p class="notice">
          Starting DuckDB in a Web Worker. Its WebAssembly file (about 8 MB)
          downloads once; the browser caches it after that.
        </p>
      }
      @case ('ready') {
        @if (startTime(); as ms) {
          <p class="notice">
            DuckDB took {{ ms / 1000 | number: '1.1-1' }} s to start and
            generate 100,000 orders. The queries after that run in this page,
            with no server.
          </p>
        }
      }
      @case ('error') {
        <p class="notice error">
          DuckDB is not running: {{ duckdb.error()?.message }}
        </p>
      }
    }
    <ng-container [ngComponentOutlet]="component()" />
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class LiveExample {
  readonly component = input.required<Type<unknown>>();

  protected readonly duckdb = inject(DuckDB);
  /** How long DuckDB took to start, shown so the timings include the cold start. */
  protected readonly startTime = startTime();
}
