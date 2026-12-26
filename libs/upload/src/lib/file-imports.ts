import {
  Injector,
  Signal,
  assertInInjectionContext,
  inject,
  signal,
} from '@angular/core';
import {
  CsvOptions,
  DuckDB,
  RejectedRow,
  RejectedRows,
  readCsv,
  sql,
  sqlIdentifier,
  sqlLiteral,
  toSqlQuery,
} from 'ngx-duckkit';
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
  readonly table?: string | undefined;
  readonly rowCount?: number | undefined;
  /** The rows of a CSV file that are not in the table, when `csv` has `ignore_errors` and there are any. */
  readonly rejectedRows?: RejectedRows | undefined;
  /** When the status is `error`. */
  readonly error?: Error | undefined;
}

/** Options for {@link fileImports}. */
export interface FileImportsOptions {
  /** What to do when a table with the file's name exists: `rename` adds a number to the new one. */
  readonly onConflict?: 'rename' | 'replace' | undefined;
  /** The schema the tables go in. Defaults to `main`. */
  readonly schema?: string | undefined;
  /** Which files to read, and how. Defaults to `FILE_READERS`; spread it to add to it. */
  readonly readers?: FileReaders | undefined;
  /**
   * How DuckDB reads the files that are CSV, such as `{ delim: ';', decimal_separator: ',' }`. The
   * others are read without it. With `ignore_errors`, `rejectedRows` says what is missing.
   */
  readonly csv?: CsvOptions | undefined;
  /** Needed only outside an injection context. */
  readonly injector?: Injector | undefined;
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

/** Fills short rows with `NULL`. DuckDB cannot do that in parallel when a value has two lines. */
const PAD_ROWS: CsvOptions = { null_padding: true, parallel: false };

/** How many of the rows that DuckDB left out are told one by one. */
const TOLD_ROWS = 10;

/**
 * `DuckDBDataProtocol.BROWSER_FILEREADER`, without importing DuckDB-WASM into the app's first
 * bundle.
 */
const BROWSER_FILEREADER = 2;

/** What DuckDB makes of a CSV file. */
interface SniffedCsv {
  readonly delimiter: string;
  readonly skipped: number;
  /** Whether the table has a line with the names of its columns. */
  readonly header: boolean;
  /** The name of the first column. */
  readonly first: string;
  readonly columns: number;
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
 * DuckDB reads a file part by part, from where it is, so that only the table takes memory.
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
    csv = {},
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
      const loaded = await toTable(file);
      return update({ id, file, status: 'done', ...loaded });
    } catch (thrown) {
      const error =
        thrown instanceof Error ? thrown : new Error(String(thrown));
      return update({ id, file, status: 'error', error });
    }
  }

  async function toTable(file: File) {
    const extension = extensionOf(file.name, Object.keys(readers));
    const reader = Object.hasOwn(readers, extension)
      ? readers[extension]
      : undefined;
    if (!reader) {
      throw new Error(
        `Cannot read ${extension || 'a file without an extension'}. Use ${Object.keys(readers).join(', ')}.`,
      );
    }

    // DuckDB would make a table of it, with a column that nobody has written.
    if (!file.size) throw new Error('The file is empty.');

    // Our own name, never the file's: it goes into the SQL text. Nor one that another tab may
    // give, when the tabs share a database.
    const path = `ngx-duckkit-upload-${Math.random().toString(36).slice(2)}${extension}`;
    const db = await duckdb.database();
    // Neither this nor dropFile() is waited for: a worker that crashes never answers them, while
    // the queries reject. It takes what it is sent in order, so the queries find the file.
    db.registerFileHandle(path, file, BROWSER_FILEREADER, true).catch(
      () => undefined,
    );
    try {
      const table = await nameFor(file, extension);
      const target = sqlIdentifier(schema, table);
      const isCsv = reader === 'read_csv';
      const rejects =
        isCsv && csv.ignore_errors
          ? // DuckDB takes no name here that needs quotes. Others may import at the same time.
            `ngx_duckkit_rejects_${Math.random().toString(36).slice(2)}`
          : undefined;
      const rows = isCsv
        ? readCsv(path, {
            ...csv,
            ...((await isUneven(path, file)) && PAD_ROWS),
            ...(rejects && {
              rejects_table: rejects,
              rejects_scan: `${rejects}_scan`,
            }),
          })
        : sql`${sqlIdentifier(reader)}(${sqlLiteral(path)})`;
      let rejectedRows: RejectedRows | undefined;
      try {
        await duckdb.query(
          sql`${toSqlQuery(onConflict === 'replace' ? 'CREATE OR REPLACE TABLE' : 'CREATE TABLE')} ${target} AS FROM ${rows}`,
          // For the resources that show the table it replaces.
          {
            changes: [
              schema.replace(/[A-Z]/g, (c) => c.toLowerCase()) === 'main'
                ? table
                : [schema, table],
            ],
          },
        );
        rejectedRows = rejects ? await takeRejected(rejects) : undefined;
      } finally {
        if (rejects) {
          const drop = [rejects, `${rejects}_scan`].map(
            (name) => `DROP TABLE IF EXISTS temp.main.${name}`,
          );
          await duckdb.exec(toSqlQuery(drop.join('; '))).catch(() => undefined);
        }
      }
      const [counted] = await duckdb.query<{ rowCount: number }>(
        sql`SELECT count(*)::DOUBLE AS "rowCount" FROM ${target}`,
      );
      return {
        table,
        rowCount: counted?.rowCount,
        ...(rejectedRows && { rejectedRows }),
      };
    } finally {
      db.dropFile(path).catch(() => undefined);
    }
  }

  /** The rows that DuckDB left out, if any, from its temporary tables. */
  async function takeRejected(
    rejects: string,
  ): Promise<RejectedRows | undefined> {
    // A row can have several errors. The first is why DuckDB stopped at it.
    const rows = await duckdb.query<Required<RejectedRow> & { count: number }>(
      sql`SELECT line::DOUBLE AS line, min_by(error_message, rowid) AS reason, min_by(coalesce(column_name, ''), rowid) AS "column", min_by(coalesce(csv_line, ''), rowid) AS text, (count(*) OVER ())::DOUBLE AS count FROM ${sqlIdentifier('temp', 'main', rejects)} GROUP BY line ORDER BY line LIMIT ${TOLD_ROWS}`,
    );
    const [first] = rows;
    if (!first) return undefined;
    return {
      count: first.count,
      first: rows.map(({ line, reason, column, text }) => ({
        line,
        reason,
        ...(column && { column }),
        text,
      })),
    };
  }

  /**
   * Whether DuckDB would misread a CSV file whose rows are not all as long. It takes the longest
   * run of even rows for the table, and leaves out what is before it, or it sees one column.
   * With `ignore_errors`, `null_padding` or `columns`, the app has said what to do with those rows.
   * With `skip`, DuckDB leaves out no other, and says so when they are not as long.
   */
  async function isUneven(path: string, file: File): Promise<boolean> {
    const { ignore_errors, null_padding, columns, skip } = csv;
    if (ignore_errors || null_padding !== undefined || columns || skip)
      return false;
    const sniff = async (options: CsvOptions) => {
      // It takes the same arguments.
      const reader = readCsv(path, { ...csv, ...options }).text;
      const [found] = await duckdb.query<SniffedCsv>(
        toSqlQuery(
          `SELECT Delimiter AS delimiter, SkipRows::DOUBLE AS skipped, HasHeader AS header, Columns[1].name AS first, len(Columns)::DOUBLE AS columns FROM ${reader.replace('read_csv', 'sniff_csv')}`,
        ),
      );
      return found;
    };
    try {
      const found = await sniff({});
      if (!found || (found.columns > 1 && found.skipped === 0)) return false;
      const padded = await sniff(PAD_ROWS);
      if (!padded || padded.columns < 2) return false;
      const { delimiter } = padded;
      if (found.columns === 1 && found.first.includes(delimiter)) return true;
      const start = await startOf(file, csv.compression);
      // A title above the table has no delimiter in it, or only as punctuation; a row has.
      const lines = new TextDecoder(
        csv.encoding?.toLowerCase().replace('latin-1', 'latin1'),
      )
        .decode(start)
        .split(/\r\n|\n|\r/, found.skipped + 1);
      const first = lines[found.skipped] ?? '';
      const mayBeTitle = found.header && separates(first, delimiter);
      return lines
        .slice(0, found.skipped)
        .some((line) =>
          mayBeTitle
            ? separates(line, delimiter)
            : unquoted(line).includes(delimiter),
        );
    } catch {
      // Reading it says what is wrong.
      return false;
    }
  }

  async function nameFor(file: File, extension: string): Promise<string> {
    const name = tableNameFor(file.name, extension);
    if (onConflict === 'replace') return name;
    // Not those of other databases. A temporary table hides one with the same name.
    const taken = await duckdb.query<{ name: string }>(
      sql`SELECT table_name AS name FROM information_schema.tables WHERE lower(table_schema) = lower(${schema}) AND table_catalog IN (current_database(), 'temp')`,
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

/** The line without its quoted parts, in which a delimiter is text. */
function unquoted(line: string): string {
  return line.replace(/"(?:[^"]|"")*"/g, '');
}

/** Whether the line has a delimiter that is not punctuation, as in `Sales, 2026`. */
function separates(line: string, delimiter: string): boolean {
  const [, ...after] = unquoted(line).split(delimiter);
  return after.some((text) => !/^\s/.test(text));
}

/** The first bytes of a file, unpacked. */
async function startOf(
  file: File,
  compression: string | undefined,
): Promise<BufferSource> {
  const start = new Uint8Array(await file.slice(0, 65_536).arrayBuffer());
  const isPacked =
    compression === 'gzip' || (!compression && /\.gz$/i.test(file.name));
  if (!isPacked) return start;
  const unpacked = new DecompressionStream('gzip');
  const writer = unpacked.writable.getWriter();
  // The rest of the file is missing, which is an error only after what there is.
  writer.write(start).catch(() => undefined);
  const { value } = await unpacked.readable.getReader().read();
  return value ?? new ArrayBuffer(0);
}
