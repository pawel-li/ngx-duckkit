// Compiled, never run: an app with `exactOptionalPropertyTypes` can pass on an option that it may
// not have, and with `noUncheckedIndexedAccess` a row by its index may be missing.
import {
  CsvLoadOptions,
  CsvOptions,
  DuckDB,
  DuckDBOptions,
  DuckDBTableOptions,
  FromHttpOptions,
  IncrementalOptions,
  InstantiateDuckDBOptions,
  OpfsOptions,
  QueryOptions,
  RefreshOptions,
  SqlResourceOptions,
  SqlResourceValueOptions,
  SqlRowParserOptions,
  TableResourceOptions,
  parseRows,
  provideDuckDB,
  sql,
  sqlResource,
  tableResource,
} from 'ngx-duckkit';
import { DatabaseSchemaOptions } from 'ngx-duckkit-schema-tree';
import 'ngx-duckkit-schema-tree/ui';
import { SqlRunnerOptions } from 'ngx-duckkit-sql-editor';
import 'ngx-duckkit-sql-editor/ui';
import { FileImportsOptions } from 'ngx-duckkit-upload';
import 'ngx-duckkit-upload/ui';
import { DuckDBTestingOptions } from 'ngx-duckkit/testing';
import { z } from 'zod';

const Order = z.object({ id: z.number(), note: z.string().optional() });
type Order = z.infer<typeof Order>;

export function options(
  duckdb: DuckDB,
  timeout: number | undefined,
  signal: AbortSignal | undefined,
  validate: 'first' | undefined,
) {
  const query = sql`SELECT id FROM orders`;
  provideDuckDB({ init: undefined, bigint: undefined, log: undefined });
  const orders = sqlResource(query, Order, { timeout, validate });
  const order = sqlResource.first(query, Order, { timeout });
  const id = sqlResource.scalar<number>(query, { timeout });
  tableResource(() => [{ id: 1 }], { types: undefined });
  return { orders, order, id, rows: duckdb.query(query, { signal, timeout }) };
}

export async function rows(duckdb: DuckDB) {
  const [order] = await duckdb.query(sql`SELECT id FROM orders`, Order);
  const [parsed] = await parseRows([{ id: 1 }], Order);
  // @ts-expect-error There may be no row.
  console.log(order.id, parsed?.id);
}

/** The options of `T` that can be left out, each as `undefined`. */
type AllUndefined<T> = {
  [K in keyof T as object extends Pick<T, K> ? K : never]: undefined;
};

/** Whether each option of `T` that can be left out also takes `undefined`. */
type TakesUndefined<T> =
  AllUndefined<T> extends Pick<T, keyof T & keyof AllUndefined<T>>
    ? true
    : false;

type Check<T extends true> = T;

export type AllOptions = [
  Check<TakesUndefined<CsvLoadOptions>>,
  Check<TakesUndefined<CsvOptions>>,
  Check<TakesUndefined<DatabaseSchemaOptions>>,
  Check<TakesUndefined<DuckDBOptions>>,
  Check<TakesUndefined<DuckDBTableOptions>>,
  Check<TakesUndefined<DuckDBTestingOptions>>,
  Check<TakesUndefined<FileImportsOptions>>,
  Check<TakesUndefined<FromHttpOptions>>,
  Check<TakesUndefined<IncrementalOptions>>,
  Check<TakesUndefined<InstantiateDuckDBOptions>>,
  Check<TakesUndefined<OpfsOptions>>,
  Check<TakesUndefined<QueryOptions>>,
  Check<TakesUndefined<RefreshOptions>>,
  Check<TakesUndefined<SqlResourceOptions<Order>>>,
  Check<TakesUndefined<SqlResourceValueOptions<Order>>>,
  Check<TakesUndefined<SqlRowParserOptions>>,
  Check<TakesUndefined<SqlRunnerOptions>>,
  Check<TakesUndefined<TableResourceOptions>>,
];
