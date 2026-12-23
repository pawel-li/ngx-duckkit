import { ApplicationConfig, Component, inject } from '@angular/core';
import {
  DuckDB,
  fromHttp,
  provideDuckDB,
  selfHostedBundles,
  sqlResource,
} from 'ngx-duckkit';

@Component({
  selector: 'app-root',
  template: `
    <button type="button" (click)="ducks.reload()">Reload</button>
    <p data-testid="error">{{ duckdb.error()?.message }}</p>
    <ul>
      @for (duck of ducks.hasValue() ? ducks.value() : []; track duck.name) {
        <li>{{ duck.name }} {{ duck.color }} {{ duck.origin }}</li>
      }
    </ul>
  `,
})
export class Tables {
  readonly duckdb = inject(DuckDB);
  readonly ducks = sqlResource<{ name: string; color: string; origin: string }>(
    ({ sql }) =>
      sql`SELECT * FROM colors JOIN origins USING (name) ORDER BY name`,
  );
}

export const tablesConfig: ApplicationConfig = {
  providers: [
    provideDuckDB({
      bundles: selfHostedBundles(),
      tables: {
        // Relative, which DuckDB's worker cannot resolve itself.
        colors: 'data/colors.csv',
        origins: fromHttp('data/origins.csv'),
      },
    }),
  ],
};
