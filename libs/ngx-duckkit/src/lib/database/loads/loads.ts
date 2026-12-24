import { tableToRows } from '../../core/rows/rows';
import { sqlIdentifier, sqlString } from '../../core/sql/sql';
import { currentSchema } from '../catalog/catalog';
import { DuckDBTableOptions, TableTarget } from '../tables/types';
import { LIBRARY_SCHEMA } from './constants';
import { LoadsTable, TableLoad } from './types';

/**
 * Remembers when each of the `tables` was loaded, and up to which version, for those with options
 * that go by it. In a table of the database too, when that is kept for the next visit.
 */
export class TableLoads {
  readonly #loads: Map<string, TableLoad>;
  readonly #table: LoadsTable | undefined;

  constructor(
    loads: Iterable<readonly [name: string, TableLoad]> = [],
    table?: LoadsTable,
  ) {
    this.#loads = new Map(loads);
    this.#table = table;
  }

  /** The version after which changes to a table are missing, if that is known. */
  since(name: string): string | undefined {
    return this.#loads.get(name)?.since;
  }

  /** Whether a table was loaded longer ago than its `maxAge`. */
  isOld(name: string, { maxAge }: DuckDBTableOptions): boolean {
    if (maxAge === undefined) return false;
    const age = Date.now() - (this.#loads.get(name)?.loadedAt ?? NaN);
    // Also when nobody knows, or when the clock was ahead then.
    return !(age >= 0 && age <= maxAge);
  }

  async set(
    name: string,
    options: DuckDBTableOptions,
    { loadedAt, since }: TableLoad,
  ): Promise<void> {
    if (!isNoted(options)) return;
    this.#loads.set(name, { loadedAt, since });
    const values = [
      sqlString(name),
      loadedAt,
      textOrNull(since),
      textOrNull(options.incremental?.version),
    ].join(', ');
    await this.#table?.query(
      `INSERT OR REPLACE INTO ${this.#table.name} VALUES (${values})`,
    );
  }

  /** Replaces a table with `create`, which gives the version that its new rows reach. */
  async replace(
    name: string,
    options: DuckDBTableOptions,
    loadedAt: number,
    create: () => Promise<string | undefined>,
  ): Promise<void> {
    // The page may close before the end, and the old version says nothing about the new rows.
    if (this.#loads.delete(name)) {
      await this.#table?.query(
        `DELETE FROM ${this.#table.name} WHERE name = ${sqlString(name)}`,
      );
    }
    await this.set(name, options, { loadedAt, since: await create() });
  }
}

/** The loads from earlier visits, from a table that is created if some of `tables` go by them. */
export async function readLoads(
  tables: ReadonlyMap<string, DuckDBTableOptions>,
  target: TableTarget,
): Promise<TableLoads> {
  if (![...tables.values()].some(isNoted)) return new TableLoads();

  const { query } = target;
  const [database] = await currentSchema(target);
  const schema = sqlIdentifier(database, LIBRARY_SCHEMA).text;
  const name = sqlIdentifier(database, LIBRARY_SCHEMA, 'loads').text;
  await query(`CREATE SCHEMA IF NOT EXISTS ${schema}`);
  await query(
    `CREATE TABLE IF NOT EXISTS ${name} (name VARCHAR PRIMARY KEY, loaded_at DOUBLE, since VARCHAR, version VARCHAR)`,
  );
  const rows = tableToRows(await query(`FROM ${name}`)) as {
    name: string;
    loaded_at: number;
    since: string | null;
    version: string | null;
  }[];
  const loads = rows.map(({ name, loaded_at, since, version }) => {
    // The version of another column says nothing about this one.
    const same = version === tables.get(name)?.incremental?.version;
    const load = { loadedAt: loaded_at, since: (same && since) || undefined };
    return [name, load] as const;
  });
  return new TableLoads(loads, { name, query });
}

function isNoted({ maxAge, incremental }: DuckDBTableOptions): boolean {
  return maxAge !== undefined || incremental !== undefined;
}

function textOrNull(value: string | undefined): string {
  return value === undefined ? 'NULL' : sqlString(value);
}
