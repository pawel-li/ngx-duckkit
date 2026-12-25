import type { AsyncDuckDB } from '@duckdb/duckdb-wasm';

/** Runs statements on a connection of their own and closes it: for settings of the whole database. */
export async function runStatements(
  db: AsyncDuckDB,
  ...statements: readonly string[]
): Promise<void> {
  const connection = await db.connect();
  try {
    for (const statement of statements) await connection.query(statement);
  } finally {
    await connection.close();
  }
}
