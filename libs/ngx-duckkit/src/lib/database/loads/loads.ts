import { tableToRows } from '../../core/rows/rows';
import { sqlIdentifier, sqlString } from '../../core/sql/sql';
import { currentSchema } from '../catalog/catalog';
import { TableTarget } from '../catalog/types';
import { LIBRARY_SCHEMA } from './constants';
import { LoadListener, LoadOptions, LoadsTable, TableLoad } from './types';

/**
 * Remembers when each of the `tables` was loaded, and up to which version, for those with options
 * that go by it. In a table of the database too, when that is kept for the next visit.
 */
export class TableLoads {
  readonly #tables: ReadonlyMap<string, LoadOptions>;
  readonly #table: LoadsTable | undefined;
  readonly #onLoad: LoadListener | undefined;
  readonly #loads = new Map<string, TableLoad>();

  constructor(
    tables: ReadonlyMap<string, LoadOptions> = new Map(),
    table?: LoadsTable,
    onLoad?: LoadListener,
  ) {
    this.#tables = tables;
    this.#table = table;
    this.#onLoad = onLoad;
  }

  /** Reads what the database has of them: from earlier visits, and from other tabs. */
  async read(): Promise<void> {
    if (!this.#table) return;
    const rows = tableToRows(
      await this.#table.query(`FROM ${this.#table.name}`),
    ) as {
      name: string;
      loaded_at: number;
      since: string | null;
      version: string | null;
    }[];
    this.#loads.clear();
    for (const { name, loaded_at, since, version } of rows) {
      // The version of another column says nothing about this one.
      const same = version === this.#tables.get(name)?.incremental?.version;
      const load = { loadedAt: loaded_at, since: (same && since) || undefined };
      this.#loads.set(name, load);
      this.#onLoad?.(name, loaded_at);
    }
  }

  /** The version after which changes to a table are missing, if that is known. */
  since(name: string): string | undefined {
    return this.#loads.get(name)?.since;
  }

  /** Whether a table was loaded longer ago than its `maxAge`. */
  isOld(name: string, { maxAge }: LoadOptions): boolean {
    if (maxAge === undefined) return false;
    const age = Date.now() - (this.#loads.get(name)?.loadedAt ?? NaN);
    // Also when nobody knows, or when the clock was ahead then.
    return !(age >= 0 && age <= maxAge);
  }

  async set(
    name: string,
    options: LoadOptions,
    { loadedAt, since }: TableLoad,
  ): Promise<void> {
    this.#loads.set(name, { loadedAt, since });
    this.#onLoad?.(name, loadedAt);
    if (!isNoted(options)) return;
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
    options: LoadOptions,
    loadedAt: number,
    create: (replaced: () => void) => Promise<string | undefined>,
  ): Promise<void> {
    const previous = this.#loads.get(name);
    // The page may close before the end, and the old version says nothing about the new rows.
    if (this.#loads.delete(name) && isNoted(options)) {
      await this.#table?.query(
        `DELETE FROM ${this.#table.name} WHERE name = ${sqlString(name)}`,
      );
    }
    let isReplaced = false;
    let since: string | undefined;
    try {
      since = await create(() => {
        isReplaced = true;
      });
    } catch (error) {
      if (!isReplaced && previous) {
        await this.set(name, options, previous).catch(() => undefined);
      } else if (isReplaced) {
        this.#onLoad?.(name, undefined);
      }
      throw error;
    }
    await this.set(name, options, { loadedAt, since });
  }
}

/** The loads from earlier visits, from a table that is created if some of `tables` go by them. */
export async function readLoads(
  tables: ReadonlyMap<string, LoadOptions>,
  target: TableTarget,
  onLoad?: LoadListener,
): Promise<TableLoads> {
  if (![...tables.values()].some(isNoted))
    return new TableLoads(tables, undefined, onLoad);

  const { query } = target;
  const [database] = await currentSchema(target);
  const schema = sqlIdentifier(database, LIBRARY_SCHEMA).text;
  const name = sqlIdentifier(database, LIBRARY_SCHEMA, 'loads').text;
  await query(`CREATE SCHEMA IF NOT EXISTS ${schema}`);
  await query(
    `CREATE TABLE IF NOT EXISTS ${name} (name VARCHAR PRIMARY KEY, loaded_at DOUBLE, since VARCHAR, version VARCHAR)`,
  );
  const loads = new TableLoads(tables, { name, query }, onLoad);
  await loads.read();
  return loads;
}

function isNoted({ maxAge, incremental }: LoadOptions): boolean {
  return maxAge !== undefined || incremental !== undefined;
}

function textOrNull(value: string | undefined): string {
  return value === undefined ? 'NULL' : sqlString(value);
}
