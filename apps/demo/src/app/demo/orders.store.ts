import { computed, debounced } from '@angular/core';
import {
  patchState,
  signalStore,
  withComputed,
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

const NO_FILTERS: Filters = {
  region: 'All',
  minAmount: 0,
  product: '',
};

/** The filters, and two queries that follow them. */
export const OrdersStore = signalStore(
  withState(NO_FILTERS),
  withProps(({ region, minAmount, product }) => {
    // Waits for a pause: a slider changes many times a second.
    const amount = debounced(minAmount, 150);
    const search = debounced(() => product().trim(), 250);

    // Both queries have the same filters.
    const where = (sql: SqlTag) => sql`
      WHERE amount >= ${amount.value()}
      ${region() === 'All' ? sql`` : sql`AND region = ${region()}`}
      AND product ILIKE '%' || ${search.value()} || '%'`;

    // Shows the old rows until the new ones are here.
    const options = { defaultValue: [], keepPrevious: true };

    return {
      _summary: sqlResource<RegionSummary>(
        ({ sql }) => sql`
          SELECT
            region,
            count(*) AS orders,
            sum(amount) AS revenue
          FROM orders ${where(sql)}
          GROUP BY region
          ORDER BY revenue DESC`,
        options,
      ),
      _top: sqlResource<Order>(
        ({ sql }) => sql`
          SELECT * FROM orders ${where(sql)}
          ORDER BY amount DESC, id
          LIMIT 8`,
        options,
      ),
    };
  }),
  withComputed(({ _summary, _top }) => ({
    // After an error value() throws, and the page shows the error.
    summary: computed(() =>
      _summary.hasValue() ? _summary.value() : [],
    ),
    top: computed(() => (_top.hasValue() ? _top.value() : [])),
  })),
  withComputed(({ summary, _summary, _top }) => ({
    orderCount: computed(() =>
      summary().reduce((sum, r) => sum + r.orders, 0),
    ),
    revenue: computed(() =>
      summary().reduce((sum, r) => sum + r.revenue, 0),
    ),
    maxRevenue: computed(() =>
      Math.max(1, ...summary().map((r) => r.revenue)),
    ),
    loading: computed(
      () => _summary.isLoading() || _top.isLoading(),
    ),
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
