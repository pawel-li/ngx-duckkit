import {
  EnvironmentInjector,
  inject,
  runInInjectionContext,
} from '@angular/core';

// What the examples of a resolver and a guard need of
// @angular/router, which this repository does not install.

export interface ActivatedRouteSnapshot {
  readonly paramMap: { get(name: string): string | null };
}

export type ResolveFn<T> = (
  route: ActivatedRouteSnapshot,
) => T | Promise<T>;

export type CanActivateFn = ResolveFn<boolean>;

/**
 * Gives a function that calls a resolver or a guard as the router
 * does for the route `orders/:id`: in an injection context, which
 * ends with the first `await`.
 */
export function injectOrderRoute() {
  const injector = inject(EnvironmentInjector);
  return async <T>(id: number, call: ResolveFn<T>): Promise<T> => {
    const paramMap = {
      get: (name: string) => (name === 'id' ? String(id) : null),
    };
    return runInInjectionContext(injector, () =>
      call({ paramMap }),
    );
  };
}
