import {
  Component,
  Injectable,
  inject,
  signal,
} from '@angular/core';
import { DuckDB, sql } from 'ngx-duckkit';
// In your app, CanActivateFn is from '@angular/router'.
import { CanActivateFn, injectOrderRoute } from './router';

/** Who is signed in. Your app would ask its server. */
@Injectable({ providedIn: 'root' })
export class Session {
  async user() {
    return { name: 'Ana', region: 'EMEA' };
  }
}

// #region docs
// In your routes:
// { path: 'orders/:id', …, canActivate: [isOwnOrder] }
export const isOwnOrder: CanActivateFn = async (route) => {
  // Before the first await, as inject() does not work after it.
  const duckdb = inject(DuckDB);
  const user = await inject(Session).user();

  const found = await duckdb.query(sql`
    SELECT id FROM orders
    WHERE id = ${Number(route.paramMap.get('id'))}
      AND region = ${user.region}`);
  return found.length > 0;
};
// #endregion docs

@Component({
  selector: 'app-guard',
  template: `
    <div>
      @for (id of [1, 2, 3]; track id) {
        <button type="button" (click)="open(id)">
          Open order {{ id }}
        </button>
      }
    </div>

    @if (answer(); as text) {
      <p>{{ text }}</p>
    }
  `,
})
export class Guard {
  readonly #route = injectOrderRoute();
  readonly answer = signal('');

  async open(id: number) {
    this.answer.set(
      (await this.#route(id, isOwnOrder))
        ? `Order ${id} opens.`
        : `Order ${id} does not open, as it is not from EMEA.`,
    );
  }
}
