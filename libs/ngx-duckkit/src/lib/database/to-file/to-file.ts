import type { AsyncDuckDB } from '@duckdb/duckdb-wasm';
import { toSqlQuery } from '../../core/sql/sql';
import { SqlQuery } from '../../core/sql/types';
import { withFile } from '../files/files';
import { formatIn } from '../tables/tables';
import { DuckDBTableFormat } from '../tables/types';
import { COPY_PREFIX, FILE_WRITERS } from './constants';

/** The format for a file with this name. Throws when its extension gives none. */
export function writableFormat(name: string): DuckDBTableFormat {
  const format = formatIn(name);
  if (format) return format;
  throw new TypeError(
    `[ngx-duckkit] toFile() cannot write "${name}": its extension must be one of ${Object.keys(FILE_WRITERS).join(', ')}.`,
  );
}

/**
 * Has DuckDB write the rows of a query to a file in its worker's memory, and gives the file.
 * `run` runs the statement for it.
 */
export async function writeFile(
  db: AsyncDuckDB,
  { text, params }: SqlQuery,
  name: string,
  run: (copy: SqlQuery) => Promise<unknown>,
): Promise<File> {
  const { options, type } = FILE_WRITERS[writableFormat(name)];
  // The file is there first, so that DuckDB in Node writes to memory too, and not to the disk.
  const data = await withFile(db, new Uint8Array(0), async (path) => {
    // The bracket is on a line of its own, as the query may end with a comment. DuckDB would
    // write to a second file and then rename it, for others who read it meanwhile: nobody does.
    const copy = `${COPY_PREFIX}${text.replace(/[\s;]+$/, '')}\n) TO '${path}' (${options}, USE_TMP_FILE false)`;
    await run(toSqlQuery({ text: copy, params }));
    return db.copyFileToBuffer(path);
  });
  return new File([data as Uint8Array<ArrayBuffer>], name, { type });
}
