import {
  Injector,
  ResourceParamsContext,
  ValueEqualityFn,
} from '@angular/core';
import { SqlInput, SqlQuery, SqlTag } from '../../core/sql/types';

/**
 * Options for {@link sqlResource}. A row parser is not one of them: it is `sqlResource()`'s
 * second argument, and the options come third.
 */
export interface SqlResourceOptions<T> {
  /** Value of the resource while it is idle or loading, and after `destroy()`. Defaults to `undefined`. */
  defaultValue?: NoInfer<T[]>;
  /** Equality function for the rows; when it says two results are equal, `value()` does not notify. */
  equal?: ValueEqualityFn<T[]>;
  /** Injector to create the resource in. Defaults to the current injection context. */
  injector?: Injector;
  /**
   * Name of the resource in Angular DevTools. Defaults to the SQL text for a query that never
   * changes, and to `sqlResource` otherwise.
   */
  debugName?: string;
}

/** What a {@link SqlResourceQuery} function receives: Angular's params context, plus the tag. */
export interface SqlResourceContext extends ResourceParamsContext {
  /** The `sql` tag, so a query needs no import of its own. */
  readonly sql: SqlTag;
}

/**
 * The query for {@link sqlResource}:
 *
 * - SQL text or a {@link SqlQuery}, for a query that never changes;
 * - a reactive function that builds the query with the `sql` tag it receives. It runs again
 *   when a signal it reads changes. When it returns `undefined`, the resource goes `idle` and
 *   runs nothing.
 *
 * The function must return a {@link SqlQuery}, not a string, so a value can never be pasted
 * into SQL text by mistake. To run text built at run time, such as a query typed into an SQL
 * editor, pass it through `toSqlQuery()`.
 */
export type SqlResourceQuery =
  | SqlInput
  | ((context: SqlResourceContext) => SqlQuery | undefined);
