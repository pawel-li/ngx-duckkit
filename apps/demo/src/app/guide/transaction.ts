import { Component, inject } from '@angular/core';
import { DuckDB, sql, sqlResource } from 'ngx-duckkit';

interface Pond {
  name: string;
  ducks: number;
}

@Component({
  selector: 'app-transaction',
  template: `
    <ul>
      @for (pond of ponds.value(); track pond.name) {
        <li>
          {{ pond.name }} <b>{{ pond.ducks }} ducks</b>
        </li>
      }
    </ul>

    <div>
      <button type="button" (click)="move()">Move one duck</button>
      <button type="button" (click)="move(true)">
        Move one, but fail in the middle
      </button>
    </div>
  `,
})
export class Transaction {
  // #region docs
  readonly #duckdb = inject(DuckDB);

  readonly ponds = sqlResource<Pond>(sql`FROM ponds ORDER BY name`);

  async move(fail = false) {
    const db = await this.#duckdb.database();
    const connection = await db.connect();
    try {
      await connection.query('BEGIN');
      await connection.query(`
        UPDATE ponds SET ducks = ducks - 1 WHERE name = 'North'`);
      if (fail) throw new Error('Something went wrong');
      await connection.query(`
        UPDATE ponds SET ducks = ducks + 1 WHERE name = 'South'`);
      await connection.query('COMMIT');
    } catch {
      await connection.query('ROLLBACK');
    } finally {
      await connection.close();
    }
    this.ponds.reload();
  }
  // #endregion docs
}
