import {
  Injector,
  Signal,
  assertInInjectionContext,
  inject,
  signal,
} from '@angular/core';
import { DuckDB, sql, sqlIdentifier, toSqlQuery } from 'ngx-duckkit';
import {
  FILE_READERS,
  FileReaders,
  extensionOf,
  freeName,
  tableNameFor,
} from './file-readers';

export type FileImportStatus = 'waiting' | 'loading' | 'done' | 'error';

/** A file on its way to becoming a table. */
export interface FileImport {
  readonly id: number;
  readonly file: File;
  readonly status: FileImportStatus;
  /** Once `done`: the table the file is in, and how many rows it has. */
  readonly table?: string;
  readonly rowCount?: number;
  /** When the status is `error`. */
  readonly error?: Error;
}

/** Options for {@link fileImports}. */
export interface FileImportsOptions {
  /** What to do when a table with the file's name exists: `rename` adds a number to the new one. */
  readonly onConflict?: 'rename' | 'replace';
  /** The schema the tables go in. Defaults to `main`. */
  readonly schema?: string;
  /** Which files to read, and how. Defaults to `FILE_READERS`; spread it to add to it. */
  readonly readers?: FileReaders;
  /** Needed only outside an injection context. */
  readonly injector?: Injector;
}

/** Turns files into DuckDB tables: see {@link fileImports}. */
export interface FileImports {
  /** Every file added, oldest first. */
  readonly imports: Signal<readonly FileImport[]>;
  /** The extensions it can read, for a dropzone's `accept`. */
  readonly accept: string;
  /**
   * Makes a table from each file, one after the other. Resolves to those files once all are
   * `done` or `error`. It does not reject.
   */
  add(files: readonly File[]): Promise<readonly FileImport[]>;
  /** Takes a finished file off the list. Its table stays. */
  dismiss(id: number): void;
}

/** Counts across every `fileImports()`, as they may share a database and its file names. */
let lastId = 0;

/**
 * The last import of each database. Files wait for the ones before them, from any `fileImports()`,
 * so that two with the same name get different tables.
 */
const queues = new WeakMap<DuckDB, Promise<unknown>>();

/**
 * Turns files into DuckDB tables. The files stay in the browser. Call it where you can call
 * `inject()`.
 *
 * Each file is read into memory once, copied into a table and let go of, so a file can take
 * twice its size for a moment.
 *
 * @example
 * ```ts
 * readonly files = fileImports();
 * ```
 * ```html
 * <div dkDropzone [accept]="files.accept" (dropped)="files.add($event)"></div>
 * ```
 */
export function fileImports(options: FileImportsOptions = {}): FileImports {
  if (!options.injector) assertInInjectionContext(fileImports);
  const duckdb = (options.injector ?? inject(Injector)).get(DuckDB);
  const {
    onConflict = 'rename',
    schema = 'main',
    readers = FILE_READERS,
  } = options;

  const imports = signal<readonly FileImport[]>([]);

  const update = (entry: FileImport): FileImport => {
    imports.update((all) =>
      all.map((old) => (old.id === entry.id ? entry : old)),
    );
    return entry;
  };

  async function load({ id, file }: FileImport): Promise<FileImport> {
    update({ id, file, status: 'loading' });
    try {
      const loaded = await toTable(id, file);
      return update({ id, file, status: 'done', ...loaded });
    } catch (thrown) {
      const error =
        thrown instanceof Error ? thrown : new Error(String(thrown));
      return update({ id, file, status: 'error', error });
    }
  }

  async function toTable(id: number, file: File) {
    const extension = extensionOf(file.name);
    const reader = Object.hasOwn(readers, extension)
      ? readers[extension]
      : undefined;
    if (!reader) {
      throw new Error(
        `Cannot read ${extension || 'a file without an extension'}. Use ${Object.keys(readers).join(', ')}.`,
      );
    }

    // Our own name, never the file's: it goes into the SQL text.
    const path = `ngx-duckkit-upload-${id}${extension}`;
    const bytes = new Uint8Array(await file.arrayBuffer());
    const db = await duckdb.database();
    // Neither this nor dropFile() is waited for: a worker that crashes never answers them, while
    // the queries reject. It takes what it is sent in order, so the queries find the file.
    db.registerFileBuffer(path, bytes).catch(() => undefined);
    try {
      const table = await nameFor(file);
      const target = sqlIdentifier(schema, table);
      await duckdb.query(
        sql`${toSqlQuery(onConflict === 'replace' ? 'CREATE OR REPLACE TABLE' : 'CREATE TABLE')} ${target} AS FROM ${sqlIdentifier(reader)}(${toSqlQuery(`'${path}'`)})`,
      );
      const [{ rowCount }] = await duckdb.query<{ rowCount: number }>(
        sql`SELECT count(*)::DOUBLE AS "rowCount" FROM ${target}`,
      );
      return { table, rowCount };
    } finally {
      db.dropFile(path).catch(() => undefined);
    }
  }

  async function nameFor(file: File): Promise<string> {
    const name = tableNameFor(file.name);
    if (onConflict === 'replace') return name;
    const taken = await duckdb.query<{ name: string }>(
      sql`SELECT table_name AS name FROM information_schema.tables WHERE lower(table_schema) = lower(${schema})`,
    );
    return freeName(
      name,
      taken.map((table) => table.name),
    );
  }

  return {
    imports: imports.asReadonly(),
    accept: Object.keys(readers).join(','),
    add(files) {
      const added = files.map(
        (file): FileImport => ({ id: ++lastId, file, status: 'waiting' }),
      );
      imports.update((all) => [...all, ...added]);
      const before = queues.get(duckdb) ?? Promise.resolve();
      const done = before.then(async () => {
        const finished: FileImport[] = [];
        for (const entry of added) finished.push(await load(entry));
        return finished;
      });
      queues.set(duckdb, done);
      return done;
    },
    dismiss(id) {
      imports.update((all) =>
        all.filter(
          (entry) =>
            entry.id !== id ||
            entry.status === 'waiting' ||
            entry.status === 'loading',
        ),
      );
    },
  };
}
