import { DuckkitError } from '../../core/errors/errors';
import { BigIntMode } from '../../core/rows/types';
import { TaskQueue } from '../../core/tasks/tasks';
import { DuckDBInitContext } from '../instantiate/types';
import { QueryLog } from '../log/types';
import { StartedTables } from '../tables/types';

/** A started database, with what `DuckDB` needs to run queries on it. */
export interface DuckDBSession extends DuckDBInitContext, StartedTables {
  /** Hands queries to the worker one at a time, so those aborted while they wait never reach it. */
  readonly queue: TaskQueue;
  /** Aborts when the worker fails, as far as that shows: only `fail()` tells of one that the app started. */
  readonly failure: AbortSignal;
  /** Says that DuckDB is broken. It ends the worker, unless the app started that. */
  readonly fail: (error: DuckkitError) => void;
  /** Aborts when the injector of `DuckDB` is destroyed, which also closes the connection. */
  readonly destroyed: AbortSignal;
  /** How to return 64-bit integers. */
  readonly bigint: BigIntMode | undefined;
  /** Where the queries of the app are logged, if it wants that. */
  readonly log: QueryLog | undefined;
}
