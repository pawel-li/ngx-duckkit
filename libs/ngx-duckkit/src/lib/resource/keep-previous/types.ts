import { PromiseResourceOptions, ResourceParamsContext } from '@angular/core';

/** Options for `keepPreviousResource()`: those of Angular's `resource()` with a loader and params. */
export interface KeepPreviousOptions<T, R>
  extends PromiseResourceOptions<T, R> {
  params: (context: ResourceParamsContext) => R;
  debugName: string;
}

/** What the params function gave: params, `undefined` for idle, or what it threw. */
export interface RequestResult<R> {
  readonly params?: R | undefined;
  readonly thrown?: unknown;
}

/** A result of the params function, and how many times the resource had gone idle by then. */
export interface Request<R> extends RequestResult<R> {
  readonly idles: number;
}

/** The last value, which counts until the resource goes idle again. */
export interface KeptValue<T> {
  readonly value: T;
  readonly idles: number;
}
