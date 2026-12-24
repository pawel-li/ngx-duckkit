import { BigIntMode } from '../../core/rows/types';
import { TaskQueue } from '../../core/tasks/tasks';
import { DuckDBInitContext } from '../instantiate/types';
import { StartedTables } from '../tables/types';

/** A started database, with what `DuckDB` needs to run queries on it. */
export interface DuckDBSession extends DuckDBInitContext, StartedTables {
  /** Hands queries to the worker one at a time, so those aborted while they wait never reach it. */
  readonly queue: TaskQueue;
  /** Aborts when the worker fails; `undefined` for a database `instantiateDuckDB()` did not start. */
  readonly failure: AbortSignal | undefined;
  /** Aborts when the injector of `DuckDB` is destroyed, which also closes the connection. */
  readonly destroyed: AbortSignal;
  /** How to return 64-bit integers. */
  readonly bigint: BigIntMode | undefined;
}
