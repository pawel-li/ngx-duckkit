import {
  CurrencyPipe,
  DatePipe,
  DecimalPipe,
} from '@angular/common';
import { Component, inject } from '@angular/core';
import { loadTime } from './load-time';
import { OrdersStore } from './orders.store';
import { ORDER_COUNT, REGIONS } from './seed';

@Component({
  selector: 'app-orders-explorer',
  imports: [CurrencyPipe, DatePipe, DecimalPipe],
  providers: [OrdersStore],
  templateUrl: './orders-explorer.html',
})
export class OrdersExplorer {
  readonly store = inject(OrdersStore);
  readonly regions = REGIONS;
  readonly total = ORDER_COUNT;
  readonly elapsed = loadTime(() => this.store.loading());
}
