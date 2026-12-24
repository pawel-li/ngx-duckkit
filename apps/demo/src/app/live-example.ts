import { NgComponentOutlet } from '@angular/common';
import {
  Component,
  Type,
  effect,
  inject,
  input,
  output,
} from '@angular/core';
import { DuckDB, DuckDBStatus } from 'ngx-duckkit';
import { Tailwind } from './components/tailwind';
import { startTime } from './demo/load-time';

/** What the card around an example shows about its database. */
export interface LiveStatus {
  readonly state: DuckDBStatus;
  /** How long DuckDB took to start, if this example started it. */
  readonly seconds: number | undefined;
  /** Why DuckDB is not running. */
  readonly message: string | undefined;
}

/**
 * An example on a docs page. Its look comes from
 * `docs/.vitepress/theme/live-example.css`.
 */
@Component({
  selector: 'app-live-example',
  imports: [NgComponentOutlet, Tailwind],
  template: `
    @if (tailwind()) {
      @defer (on immediate) {
        <app-tailwind
          class="live-example"
          [component]="component()"
        />
      }
    } @else {
      <div class="live-example">
        <ng-container [ngComponentOutlet]="component()" />
      </div>
    }
  `,
})
export class LiveExample {
  readonly component = input.required<Type<unknown>>();
  /** Whether it has styled components, which need Tailwind CSS. */
  readonly tailwind = input(false);
  readonly status = output<LiveStatus>();

  constructor() {
    const duckdb = inject(DuckDB);
    const started = startTime();
    effect(() => {
      const ms = started();
      this.status.emit({
        state: duckdb.status(),
        seconds: ms === undefined ? undefined : ms / 1000,
        message: duckdb.error()?.message,
      });
    });
  }
}
