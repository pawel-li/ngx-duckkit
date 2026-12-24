import { Component, inject, signal } from '@angular/core';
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
      <button type="button" (click)="press()">Move one duck</button>
      <button type="button" (click)="press(true)">
        Move one, but fail in the middle
      </button>
    </div>
    @if (problem(); as text) {
      <p role="alert">{{ text }}</p>
    }
  `,
})
export class Transaction {
  readonly problem = signal('');

  async press(fail = false) {
    this.problem.set('');
    try {
      await this.move(fail);
    } catch (error) {
      this.problem.set((error as Error).message);
    }
  }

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
    } catch (error) {
      // It fails after a COMMIT that failed, as nothing is open then.
      await connection.query('ROLLBACK').catch(() => undefined);
      // The caller has to know that nothing was saved.
      throw error;
    } finally {
      await connection.close();
    }
    this.ponds.reload();
  }
  // #endregion docs
}
