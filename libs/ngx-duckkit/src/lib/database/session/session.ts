import { isDuckkitError, messageOf } from '../../core/errors/errors';
import { toSqlQuery } from '../../core/sql/sql';
import { AbortSignals } from '../../core/tasks/types';
import { SqlQueryError, workerFailed } from '../errors/errors';
import { SIGN_OF_LIFE } from '../instantiate/constants';
import { ANSWER_LIMIT, ASKED } from './constants';
import { DuckDBSession } from './types';

/**
 * Finds out whether DuckDB is broken after a query failed with `error`, and then has its worker
 * fail. After a trap in WebAssembly every query fails, but the error does not tell: that of an
 * extension which did not download looks the same, and DuckDB goes on. So this asks for something
 * that DuckDB answers as long as it works. It asks nothing once one of `signals` has aborted.
 *
 * Without an answer, it resolves after a while, as something else may run in the worker. What
 * comes later still counts.
 */
export async function checkEngine(
  { connection, fail }: DuckDBSession,
  error: unknown,
  signals: AbortSignals,
): Promise<void> {
  if (!isDoubtful(error) || ASKED.has(error)) return;
  if (signals.some((signal) => signal?.aborted)) return;
  ASKED.add(error);
  const answer = connection.query(SIGN_OF_LIFE).then(
    () => undefined,
    (cause: unknown) => {
      // It works when it says itself what is wrong, as in a transaction that it has given up.
      if (isDoubtful(new SqlQueryError(toSqlQuery(SIGN_OF_LIFE), cause)))
        fail(workerFailed(reasonOf(error), error));
    },
  );
  await new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ANSWER_LIMIT);
    void answer.then(() => {
      clearTimeout(timer);
      resolve();
    });
  });
}

/** Whether an error is not from DuckDB itself, or is the kind after which it answers nothing. */
function isDoubtful(error: unknown): error is object {
  if (error instanceof SqlQueryError)
    return error.kind === undefined || error.kind === 'FATAL';
  return typeof error === 'object' && error !== null && !isDuckkitError(error);
}

/** Without what `SqlQueryError` says of extensions, which are not to blame here. */
function reasonOf(error: unknown): string {
  return messageOf(
    error instanceof SqlQueryError && !error.kind ? error.cause : error,
  );
}
