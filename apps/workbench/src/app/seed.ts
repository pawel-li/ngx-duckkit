import type { DuckDBInitContext } from 'ngx-duckkit';

/** Two small tables to query before the user drops a file, made by DuckDB itself. */
export async function seed({ connection }: DuckDBInitContext): Promise<void> {
  await connection.query(`
    CREATE TABLE ducks AS FROM (VALUES
      (1, 'Mallard', 'EMEA', 12.50::DECIMAL(5, 2)),
      (2, 'Teal', 'Americas', 7.25),
      (3, 'Eider', 'EMEA', 21.00),
      (4, 'Mandarin', 'APAC', 30.00),
      (5, 'Pintail', 'Americas', 9.75)
    ) t(id, name, region, price)`);
  await connection.query(`
    CREATE TABLE sales AS
    SELECT
      i AS id,
      1 + i % 5 AS duck_id,
      DATE '2026-01-01' + (i * 7 % 365)::INTEGER AS sold_on,
      1 + i * 13 % 9 AS quantity
    FROM range(5000) t(i)`);
}
