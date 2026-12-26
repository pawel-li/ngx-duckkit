import {
  PromiseResourceOptions,
  Resource,
  ResourceParamsContext,
  ResourceParamsStatus,
  ResourceRef,
  ResourceSnapshot,
  computed,
  linkedSignal,
  resource,
  untracked,
} from '@angular/core';

/** Options for `keepPreviousResource()`: those of Angular's `resource()` with a loader and params. */
export interface KeepPreviousOptions<T, R>
  extends PromiseResourceOptions<T, R> {
  params: (context: ResourceParamsContext) => R;
  debugName: string;
}

/** What the params function gave: params, `undefined` for idle, or what it threw. */
interface RequestResult<R> {
  readonly params?: R | undefined;
  readonly thrown?: unknown;
}

/** A result of the params function, and how many times the resource had gone idle by then. */
interface Request<R> extends RequestResult<R> {
  readonly idles: number;
}

/** The last value, which counts until the resource goes idle again. */
interface KeptValue<T> {
  readonly value: T;
  readonly idles: number;
}

/**
 * Angular's `resource()`, except that `value()` holds the last value while a new one loads,
 * instead of the default value. Going `idle` forgets that value; an error does not.
 *
 * The value is noted when it loads or is set, not when `value()` is read, so it is there even
 * if nothing read it before the next load.
 */
export function keepPreviousResource<T, R>(
  options: KeepPreviousOptions<T | undefined, R>,
): ResourceRef<T | undefined> {
  // Not a signal: it changes only just before the resource leaves the loading state, or in set().
  let kept: KeptValue<T | undefined> | undefined;
  let context: ResourceParamsContext;
  let destroyed = false;

  // A signal of its own, so that value() sees every new request. The status alone does not tell
  // two loads apart when nothing read it between them.
  const request = linkedSignal<RequestResult<R>, Request<R>>({
    source: () => {
      try {
        return { params: options.params(context) };
      } catch (thrown) {
        return { thrown };
      }
    },
    computation: (next, previous) => {
      const idles = previous?.value.idles ?? 0;
      const wentIdle =
        next.thrown === ResourceParamsStatus.IDLE ||
        (isIdle(next) && !(previous && isIdle(previous.value)));
      return { ...next, idles: wentIdle ? idles + 1 : idles };
    },
  });
  const keep = (value: T | undefined) => {
    kept = { value, idles: untracked(request).idles };
  };

  const inner = resource<T | undefined, R>({
    ...options,
    params: (paramsContext) => {
      context = paramsContext;
      const result = request();
      if ('thrown' in result) throw result.thrown;
      return result.params as R;
    },
    loader: async (loaderParams) => {
      const value = await options.loader(loaderParams);
      // Angular drops the result of an older request, so it is not kept either.
      const wanted = untracked(request).params === loaderParams.params;
      if (wanted && !loaderParams.abortSignal.aborted) keep(value);
      return value;
    },
  });

  const value = linkedSignal<T | undefined>(
    () => {
      const status = inner.status();
      // During a reload after an error, Angular gives the default value and still the old error.
      const loading =
        status === 'loading' || (status === 'reloading' && inner.error());
      if (loading && kept?.idles === request().idles) {
        return kept.value === undefined ? inner.value() : kept.value;
      }
      return inner.value();
    },
    {
      ...(options.equal && { equal: options.equal }),
      debugName: options.debugName,
    },
  );
  const set = (next: T | undefined) => {
    if (destroyed) return;
    // Ensure inner.params() has initialized `context` before keep() reads request().
    untracked(inner.status);
    inner.set(next);
    keep(untracked(inner.value));
  };
  const update = (updater: (value: T | undefined) => T | undefined) =>
    set(updater(untracked(value)));
  value.set = set;
  value.update = update;

  const hasValue = computed(
    () => inner.status() !== 'error' && value() !== undefined,
  );
  const snapshot = computed<ResourceSnapshot<T | undefined>>(() => {
    const status = inner.status();
    return status === 'error'
      ? { status, error: inner.error() as Error }
      : { status, value: value() };
  });

  const readonlyView: Resource<T | undefined> = {
    value: value.asReadonly(),
    status: inner.status,
    error: inner.error,
    isLoading: inner.isLoading,
    snapshot,
    hasValue: hasValue as unknown as Resource<T | undefined>['hasValue'],
  };

  const ref: ResourceRef<T | undefined> = {
    value,
    status: inner.status,
    error: inner.error,
    isLoading: inner.isLoading,
    snapshot,
    hasValue: hasValue as unknown as ResourceRef<T | undefined>['hasValue'],
    set,
    update,
    reload: () => inner.reload(),
    destroy: () => {
      destroyed = true;
      kept = undefined;
      inner.destroy();
    },
    asReadonly: () => readonlyView,
  };
  return ref;
}

/** Whether the params function asked for nothing. */
function isIdle<R>(result: RequestResult<R>): boolean {
  return !('thrown' in result) && result.params === undefined;
}
