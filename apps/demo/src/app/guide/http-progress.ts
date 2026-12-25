import {
  ApplicationConfig,
  Component,
  Injectable,
  inject,
  signal,
} from '@angular/core';
import {
  DownloadProgress,
  fromHttp,
  provideDuckDB,
  sqlResource,
} from 'ngx-duckkit';

// #region docs
@Injectable({ providedIn: 'root' })
export class Loading {
  readonly orders = signal<DownloadProgress | undefined>(undefined);
}

export const appConfig: ApplicationConfig = {
  providers: [
    provideDuckDB({
      tables: {
        orders: fromHttp('/ngx-duckkit/data/orders.csv', {
          onProgress: (progress) =>
            inject(Loading).orders.set(progress),
        }),
      },
    }),
  ],
};
// #endregion docs

@Component({
  selector: 'app-http-progress',
  template: `
    @if (loading.orders(); as progress) {
      <!-- Without a value, the bar only shows that something happens. -->
      <progress
        aria-label="Loading the orders"
        [attr.value]="
          progress.total === undefined ? null : progress.loaded
        "
        [max]="progress.total || 1"
      ></progress>
      {{ progress.loaded }} bytes
    }
    <ul>
      @for (order of orders.value(); track order.id) {
        <li>
          {{ order.product }} <b>{{ order.quantity }}</b>
        </li>
      }
    </ul>
  `,
})
export class HttpProgress {
  readonly loading = inject(Loading);
  readonly orders = sqlResource<{
    id: number;
    product: string;
    quantity: number;
  }>(({ sql }) => sql`SELECT * FROM orders ORDER BY id LIMIT 5`);
}
