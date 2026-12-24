import { Type } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideDuckDBTesting } from 'ngx-duckkit/testing';
import { seedOrders } from '../demo/seed';
import { Guard } from './guard';
import { Resolver } from './resolver';
import { StoreWrite } from './store-write';
import { SwitchMap } from './switch-map';

// The examples of "Outside a component", with the data of the docs.

/** Runs an example, and gives what a reader does with it. */
function open(example: Type<unknown>) {
  const fixture = TestBed.createComponent(example);
  fixture.autoDetectChanges();
  const element: HTMLElement = fixture.nativeElement;
  return {
    /** Presses a button, once it is enabled. */
    press: (name: string) =>
      vi.waitFor(() => {
        const button = Array.from(
          element.querySelectorAll('button:enabled'),
        ).find((it) => it.textContent.trim() === name);
        expect(button, name).toBeInstanceOf(HTMLButtonElement);
        (button as HTMLButtonElement).click();
      }),
    type(text: string) {
      const input = element.querySelector('input');
      if (!input) throw new Error('There is no field.');
      input.value = text;
      input.dispatchEvent(new Event('input'));
    },
    /** Waits until the items of the list, or the text, are these. */
    shows: (...texts: string[]) =>
      vi.waitFor(() => {
        const parts = Array.from(element.querySelectorAll('li, p'));
        expect(
          parts.map((it) =>
            it.textContent.replace(/\s+/g, ' ').trim(),
          ),
        ).toEqual(texts);
      }, 20_000),
  };
}

describe('Outside a component', () => {
  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideDuckDBTesting({ init: seedOrders })],
    });
  });

  it('loads an order in a resolver', async () => {
    const { press, shows } = open(Resolver);
    await press('Open order 2');
    await shows('Order 2: Duck pond $373.61');
    await press('Open order 3');
    await shows('Order 3: Bread crumbs $303.26');
  });

  it('opens only the orders of the region in a guard', async () => {
    const { press, shows } = open(Guard);
    await press('Open order 2');
    await shows('Order 2 opens.');
    await press('Open order 3');
    await shows('Order 3 does not open, as it is not from EMEA.');
  });

  it('searches while the user types', async () => {
    const { type, shows } = open(SwitchMap);
    await shows(
      'Duck pond $286.57',
      'Duck pond $373.61',
      'Bread crumbs $303.26',
      'Duck call $88.45',
      'Rubber duck $45.85',
    );
    type('rubber');
    type('no such product');
    await shows('No orders');
  });

  it('adds a task in a store, and shows it', async () => {
    const { press, type, shows } = open(StoreWrite);
    const tasks = [
      'Feed the ducks',
      'Clean the pond',
      'Order bread crumbs',
    ];
    await shows(...tasks);
    type("Count the ducks' eggs");
    await press('Add');
    await shows(...tasks, "Count the ducks' eggs");
  });
});
