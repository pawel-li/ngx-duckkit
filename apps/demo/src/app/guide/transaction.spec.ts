import { ComponentFixture, TestBed } from '@angular/core/testing';
import { DuckDB } from 'ngx-duckkit';
import { provideDuckDBTesting } from 'ngx-duckkit/testing';
import { Transaction } from './transaction';

describe('Transaction', () => {
  let fixture: ComponentFixture<Transaction>;
  let example: Transaction;

  beforeEach(async () => {
    TestBed.configureTestingModule({
      providers: [
        provideDuckDBTesting({
          init: ({ connection }) =>
            connection.query(`
              CREATE TABLE ponds (name VARCHAR, ducks INTEGER UNIQUE);
              INSERT INTO ponds VALUES ('North', 12), ('South', 3)`),
        }),
      ],
    });
    fixture = TestBed.createComponent(Transaction);
    example = fixture.componentInstance;
    await fixture.whenStable();
  });

  /** What is in the table, which the example reads again only when it worked. */
  async function ducks() {
    example.ponds.reload();
    await fixture.whenStable();
    return example.ponds.value()?.map((pond) => pond.ducks);
  }

  it('moves a duck', async () => {
    await example.move();
    await fixture.whenStable();
    expect(fixture.nativeElement.textContent).toMatch(
      /11 ducks[^]*4 ducks/,
    );
  });

  it('moves none when it fails in the middle, and says why', async () => {
    await expect(example.move(true)).rejects.toThrow(
      'Something went wrong',
    );
    expect(await ducks()).toEqual([12, 3]);

    await example.press(true);
    await fixture.whenStable();
    const alert = () =>
      fixture.nativeElement.querySelector('[role=alert]');
    expect(alert()?.textContent).toBe('Something went wrong');
    await example.press();
    await fixture.whenStable();
    expect(alert()).toBeNull();
  });

  it('gives the error of a COMMIT, and not that of the ROLLBACK after it', async () => {
    const db = await TestBed.inject(DuckDB).database();
    const other = await db.connect();
    await other.query(
      `BEGIN; INSERT INTO ponds VALUES ('East', 4)`,
    );
    // The other one is first, so South cannot have 4 ducks too.
    const connect = db.connect.bind(db);
    db.connect = async () => {
      const connection = await connect();
      const query = connection.query.bind(connection);
      connection.query = async (text: string) => {
        if (text === 'COMMIT') await other.query('COMMIT');
        return query(text);
      };
      return connection;
    };

    await expect(example.move()).rejects.toThrow(
      /Failed to commit.*"4"/,
    );
    expect(await ducks()).toEqual([4, 12, 3]);
  });
});
