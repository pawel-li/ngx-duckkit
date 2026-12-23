import type { DuckDBInitContext } from 'ngx-duckkit';

export const REGIONS = ['EMEA', 'Americas', 'APAC'] as const;
export type Region = (typeof REGIONS)[number];

export const PRODUCTS = [
  'Rubber duck',
  'Duck pond',
  'Bread crumbs',
  'Duck call',
  'Feather pillow',
  'Duck boots',
];

export interface Order {
  id: number;
  /** Milliseconds since 1970, as a `DATE` arrives. */
  ordered_on: number;
  region: Region;
  product: string;
  quantity: number;
  amount: number;
}

export const ORDER_COUNT = 100_000;

/**
 * Lets DuckDB make up 100,000 orders, so there is no file to
 * download. An app would load its own data here.
 */
export async function seedOrders({
  connection,
}: DuckDBInitContext): Promise<void> {
  const list = (values: readonly string[]) =>
    `[${values.map((v) => `'${v}'`).join(', ')}]`;
  const random = (count: number) =>
    `floor(random() * ${count})::INTEGER`;
  const pick = (values: readonly string[]) =>
    `${list(values)}[1 + ${random(values.length)}]`;

  await connection.query(`SELECT setseed(0.42)`);
  await connection.query(`
    CREATE TABLE orders AS
    SELECT
      i AS id,
      DATE '2026-01-01' + ${random(365)} AS ordered_on,
      ${pick(REGIONS)} AS region,
      ${pick(PRODUCTS)} AS product,
      1 + ${random(5)} AS quantity,
      round(5 + random() * 495, 2)::DECIMAL(10, 2) AS amount
    FROM range(1, ${ORDER_COUNT + 1}) t(i)
  `);

  // For the examples that write to the database.
  await connection.query(
    `CREATE TABLE notes (id INTEGER, body VARCHAR)`,
  );
  await connection.query(`
    CREATE TABLE tasks AS FROM (VALUES
      (1, 'Feed the ducks'),
      (2, 'Clean the pond'),
      (3, 'Order bread crumbs')
    ) t(id, title)`);
  await connection.query(`
    CREATE TABLE ponds AS FROM (VALUES
      ('North', 12), ('South', 3)
    ) t(name, ducks)`);
}
