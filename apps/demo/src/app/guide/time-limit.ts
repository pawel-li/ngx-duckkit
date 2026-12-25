import { DecimalPipe } from '@angular/common';
import {
  ApplicationConfig,
  Component,
  computed,
  inject,
  signal,
} from '@angular/core';
import {
  DUCKKIT_ERROR_CODE,
  DuckDB,
  isDuckkitError,
  provideDuckDB,
  sqlResource,
} from 'ngx-duckkit';

/** A database of its own, as the example ends it. */
export const appConfig: ApplicationConfig = {
  providers: [provideDuckDB()],
};

@Component({
  selector: 'app-time-limit',
  imports: [DecimalPipe],
  template: `
    <div>
      <button type="button" (click)="size.set(3_000_000)">
        Add up for hours
      </button>
    </div>

    @if (tooSlow()) {
      <p role="alert">
        This takes too long.
        <button type="button" (click)="restart()">
          Start again
        </button>
      </p>
    } @else if (total.hasValue()) {
      <p>
        Total: <b>{{ total.value() | number }}</b>
      </p>
    } @else {
      <p>Adding up…</p>
    }
  `,
})
export class TimeLimit {
  // #region docs
  readonly #duckdb = inject(DuckDB);
  readonly size = signal(1000);

  readonly total = sqlResource.scalar<number>(
    ({ sql }) => sql`
      SELECT sum(sqrt(a.i * b.i))
      FROM range(${this.size()}) a(i), range(${this.size()}) b(i)`,
    { timeout: 2000 },
  );

  readonly tooSlow = computed(() => {
    const error = this.total.error();
    return (
      isDuckkitError(error) &&
      error.code === DUCKKIT_ERROR_CODE.QUERY_TIMEOUT
    );
  });

  restart() {
    // DuckDB still works on the slow query. This ends it.
    this.#duckdb.restart();
    this.size.set(1000);
  }
  // #endregion docs
}
