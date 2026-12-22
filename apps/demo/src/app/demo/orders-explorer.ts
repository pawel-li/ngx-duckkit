import { CurrencyPipe, DatePipe, DecimalPipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { loadTime } from './load-time';
import { OrdersStore } from './orders.store';
import { ORDER_COUNT, REGIONS } from './seed';

@Component({
  selector: 'app-orders-explorer',
  imports: [CurrencyPipe, DatePipe, DecimalPipe],
  providers: [OrdersStore],
  templateUrl: './orders-explorer.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class OrdersExplorer {
  protected readonly store = inject(OrdersStore);
  protected readonly regions = REGIONS;
  protected readonly total = ORDER_COUNT;
  protected readonly elapsed = loadTime(() => this.store.loading());
}
