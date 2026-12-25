import type { WorkerRequest, WorkerResponse } from '../tabs/types';

/**
 * Has a worker that `failure` ends answer what it still had to with an error, and all that comes
 * later. DuckDB-WASM waits for these answers for ever, also for those to the app's own connections.
 */
export function refuseAfter(failure: AbortSignal, worker: Worker): void {
  /** The requests without an answer. */
  const open = new Set<number>();
  const post = worker.postMessage.bind(worker);
  const refuse = (requestId: number) => {
    const { name, message }: Error = failure.reason;
    const data: WorkerResponse = {
      requestId,
      type: 'ERROR',
      data: { name, message },
    };
    worker.dispatchEvent(new MessageEvent('message', { data }));
  };
  worker.postMessage = (request: WorkerRequest, transfer?: object) => {
    if (failure.aborted) return refuse(request.messageId);
    post(request, transfer as Transferable[]);
    open.add(request.messageId);
  };
  worker.addEventListener('message', ({ data }) => open.delete(data.requestId));
  failure.addEventListener('abort', () => {
    for (const id of open) refuse(id);
  });
}
