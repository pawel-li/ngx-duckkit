import { Resource, computed, debounced, linkedSignal } from '@angular/core';
import {
  patchState,
  signalStore,
  withComputed,
  withLinkedState,
  withMethods,
  withProps,
  withState,
} from '@ngrx/signals';
import { SqlTag, sqlResource } from 'ngx-duckkit';
import { Order, Region } from './seed';

interface RegionSummary {
  region: Region;
  orders: number;
  revenue: number;
}

interface Filters {
  region: Region | 'All';
  minAmount: number;
  product: string;
}

const NO_FILTERS: Filters = { region: 'All', minAmount: 0, product: '' };

/**
 * The orders explorer's state: filters live in the store, and two `sqlResource`s query the
 * in-browser database whenever they change. No request reaches a server.
 */
export const OrdersStore = signalStore(
  withState(NO_FILTERS),
  withProps(({ region, minAmount, product }) => {
    // The slider and the search box change on every input event, and DuckDB finishes every
    // query it is sent, one at a time. So the queries wait until a value has settled: one query
    // per pause instead of one per step. The search is trimmed first, so a space runs nothing.
    const settledMinAmount = debounced(minAmount, 150);
    const settledSearch = debounced(() => product().trim(), 250);

    // One WHERE clause for both queries, built from `sql` fragments so every value is bound.
    // Each query hands in its own tag, so the store needs no import of `sql`.
    const where = (sql: SqlTag) => {
      const search = settledSearch.value();
      return sql`WHERE amount >= ${settledMinAmount.value()}
        ${region() === 'All' ? sql`` : sql`AND region = ${region()}`}
        ${search ? sql`AND product ILIKE ${`%${search}%`}` : sql``}`;
    };

    return {
      _summary: sqlResource<RegionSummary>(
        ({ sql }) =>
          sql`SELECT region, count(*) AS orders, sum(amount) AS revenue
              FROM orders ${where(sql)}
              GROUP BY region ORDER BY revenue DESC`,
      ),
      _top: sqlResource<Order>(
        ({ sql }) =>
          sql`SELECT * FROM orders ${where(sql)} ORDER BY amount DESC, id LIMIT 8`,
      ),
    };
  }),
  withLinkedState(({ _summary, _top }) => ({
    summary: lastRows(_summary),
    top: lastRows(_top),
  })),
  withComputed(({ summary, _summary, _top }) => ({
    orderCount: computed(() => summary().reduce((sum, r) => sum + r.orders, 0)),
    revenue: computed(() => summary().reduce((sum, r) => sum + r.revenue, 0)),
    maxRevenue: computed(() => Math.max(1, ...summary().map((r) => r.revenue))),
    loading: computed(() => _summary.isLoading() || _top.isLoading()),
    error: computed(() => _summary.error() ?? _top.error()),
  })),
  withMethods((store) => ({
    setRegion(region: string) {
      patchState(store, { region: region as Filters['region'] });
    },
    setMinAmount(minAmount: number) {
      patchState(store, { minAmount });
    },
    setProduct(product: string) {
      patchState(store, { product });
    },
    reset() {
      patchState(store, NO_FILTERS);
    },
  })),
);

/** The rows a resource last loaded, kept while it loads new ones so the page does not flash empty. */
function lastRows<T>(resource: Resource<T[] | undefined>) {
  return linkedSignal<T[] | undefined, T[]>({
    source: () => (resource.hasValue() ? resource.value() : undefined),
    computation: (rows, previous) => rows ?? previous?.value ?? [],
  });
}
