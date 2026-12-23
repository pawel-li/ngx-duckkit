import {
  patchState,
  signalStore,
  withMethods,
  withProps,
  withState,
} from '@ngrx/signals';
import { sqlResource } from 'ngx-duckkit';

export const OrdersStore = signalStore(
  withState({ region: 'EMEA' }),
  withProps(({ region }) => ({
    orders: sqlResource<{ id: number }>(
      ({ sql }) => sql`SELECT id FROM orders WHERE region = ${region()}`,
    ),
  })),
  withMethods((store) => ({
    setRegion: (region: string) => patchState(store, { region }),
  })),
);
