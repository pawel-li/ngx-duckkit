import { Component, inject, signal } from '@angular/core';
import { bootstrapApplication } from '@angular/platform-browser';
import {
  DuckDB,
  isDuckkitError,
  provideDuckDB,
  selfHostedBundles,
  sqlResource,
} from 'ngx-duckkit';

const starts = signal(0);

@Component({
  selector: 'app-root',
  template: `
    <input
      type="number"
      aria-label="Minimum price"
      [value]="min()"
      #price
      (input)="min.set(price.valueAsNumber)"
    />
    <button type="button" (click)="ducks.reload()">Reload</button>

    <p data-testid="status">{{ duckdb.status() }}</p>
    <p data-testid="starts">{{ starts() }}</p>
    <p data-testid="code">{{ code() }}</p>
    <ul>
      @for (duck of ducks.hasValue() ? ducks.value() : []; track duck.name) {
        <li>{{ duck.name }} {{ duck.price }}</li>
      }
    </ul>
  `,
})
class App {
  readonly duckdb = inject(DuckDB);
  readonly starts = starts;
  readonly min = signal(0);
  readonly ducks = sqlResource<{ name: string; price: number }>(
    ({ sql }) =>
      sql`SELECT name, price FROM ducks WHERE price >= ${this.min()} ORDER BY price`,
  );

  /** The code of the error on show: the resource's own, or the database's. */
  code(): string {
    const error = this.ducks.error() ?? this.duckdb.error();
    return isDuckkitError(error) ? error.code : '';
  }
}

bootstrapApplication(App, {
  providers: [
    provideDuckDB({
      bundles: selfHostedBundles(),
      init: async ({ connection }) => {
        await connection.query(`
          CREATE TABLE ducks AS SELECT * FROM (VALUES
            ('Teal', 7.25::DECIMAL(5, 2)), ('Mallard', 12.5), ('Mandarin', 30)
          ) t(name, price)`);
        starts.update((n) => n + 1);
      },
    }),
  ],
}).catch((error: unknown) => console.error(error));
