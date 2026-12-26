import {
  ApplicationRef,
  Component,
  computed,
  createEnvironmentInjector,
  EnvironmentInjector,
  signal,
  viewChild,
} from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  DuckDB,
  DuckDBStartError,
  DuckkitError,
  provideDuckDB,
  sql,
  SqlQueryError,
  sqlResource,
  SqlRowValidationError,
  tableResource,
  toSqlQuery,
} from 'ngx-duckkit';
import { textOf } from '../../../src/testing/files';
import { plainStandardSchema } from '../../../src/testing/schemas';
import { provideDuckDBStub } from './provide-duckdb-stub';
import { DuckDBTestingController } from './testing-controller';

interface Order {
  id: number;
  region: string;
}

const emea: Order[] = [
  { id: 1, region: 'EMEA' },
  { id: 3, region: 'EMEA' },
];
const apac: Order[] = [{ id: 2, region: 'APAC' }];

@Component({
  selector: 'lib-orders',
  template: `
    @if (orders.isLoading()) {
      <p>Loading</p>
    } @else if (orders.error(); as error) {
      <p>{{ error.message }}</p>
      <button type="button" (click)="orders.reload()">Try again</button>
    } @else {
      @for (order of orders.value(); track order.id) {
        <li>{{ order.id }}</li>
      } @empty {
        <p>No orders</p>
      }
    }
  `,
})
class Orders {
  readonly region = signal('EMEA');
  readonly orders = sqlResource<Order>(
    ({ sql, table }) => sql`
      SELECT * FROM ${table('orders')}
      WHERE region = ${this.region()}`,
  );
}

@Component({
  selector: 'lib-page',
  imports: [Orders],
  template: `@if (shown()) {
    <lib-orders />
  }`,
})
class Page {
  readonly shown = signal(true);
  readonly orders = viewChild(Orders);
}

function setup() {
  TestBed.configureTestingModule({ providers: [provideDuckDBStub()] });
  return {
    stub: TestBed.inject(DuckDBTestingController),
    duckdb: TestBed.inject(DuckDB),
  };
}

/** The component, which has asked for its rows. */
function createOrders() {
  const services = setup();
  const fixture = TestBed.createComponent(Orders);
  TestBed.tick();
  const element: HTMLElement = fixture.nativeElement;
  return {
    ...services,
    fixture,
    component: fixture.componentInstance,
    text: () => element.textContent.replace(/\s+/g, ' ').trim(),
    button: () => element.querySelector('button') as HTMLButtonElement,
  };
}

/** What a promise rejects with. */
function caught(promise: Promise<unknown>): Promise<DuckkitError> {
  return promise.then(
    () => Promise.reject(new Error('It did not reject.')),
    (error: DuckkitError) => error,
  );
}

/** The message of what `run` throws. */
function thrown(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error('It did not throw.');
}

describe('provideDuckDBStub() with a component', () => {
  it('holds it on loading until the test answers with rows', async () => {
    const { stub, fixture, component, text } = createOrders();
    const request = stub.expectOne('FROM "orders"');
    expect(request.query.params).toEqual(['EMEA']);
    expect(request.cancelled).toBe(false);
    await new Promise((resolve) => setTimeout(resolve));
    expect(text()).toBe('Loading');

    request.flush(emea);
    await fixture.whenStable();
    expect(text()).toBe('13');
    expect(component.orders.value()).toEqual(emea);
    stub.verify();
  });

  it('shows that there are no rows', async () => {
    const { stub, fixture, text } = createOrders();
    stub.expectOne('orders').flush([]);
    await fixture.whenStable();
    expect(text()).toBe('No orders');
  });

  it('shows an error, and loads again', async () => {
    const { stub, fixture, component, text, button } = createOrders();
    stub.expectOne('orders').error('Catalog Error: There is no table orders!');
    await fixture.whenStable();
    expect(text()).toContain('Catalog Error: There is no table orders!');
    expect(component.orders.error()).toBeInstanceOf(SqlQueryError);

    button().click();
    TestBed.tick();
    expect(text()).toBe('Loading');
    stub.expectOne('orders').flush(emea);
    await fixture.whenStable();
    expect(text()).toBe('13');
  });

  it('answers sqlResource.first() and sqlResource.scalar() with rows', async () => {
    const { stub } = setup();
    const [order, none, count, wide] = TestBed.runInInjectionContext(() => [
      sqlResource.first<Order>(sql`SELECT * FROM orders LIMIT 1`),
      sqlResource.first<Order>(sql`SELECT * FROM old_orders LIMIT 1`, {
        defaultValue: apac[0],
      }),
      sqlResource.scalar<number>(sql`SELECT count(*) AS n FROM orders`),
      sqlResource.scalar<number>(sql`SELECT id, region FROM orders`),
    ]);
    TestBed.tick();
    stub.expectOne('* FROM orders').flush(emea);
    stub.expectOne('old_orders').flush([]);
    stub.expectOne('count(*)').flush([{ n: 2 }]);
    stub.expectOne('SELECT id, region').flush(emea);
    await TestBed.inject(ApplicationRef).whenStable();

    expect(order.value()).toEqual(emea[0]);
    expect(none.value()).toEqual(apac[0]);
    expect(count.value()).toBe(2);
    expect(wide.error()).toMatchObject({ code: 'too-many-columns' });
    stub.verify();
  });

  it('cancels a query when a newer one replaces it', async () => {
    const { stub, fixture, component, text } = createOrders();
    const first = stub.expectOne('orders');
    component.region.set('APAC');
    TestBed.tick();
    expect(first.cancelled).toBe(true);

    const second = stub.expectOne('orders');
    expect(second.query.params).toEqual(['APAC']);
    second.flush(apac);
    await fixture.whenStable();
    expect(text()).toBe('2');
  });

  it('cancels a query when its component is gone', () => {
    const { stub } = setup();
    const { componentInstance } = TestBed.createComponent(Page);
    TestBed.tick();
    const request = stub.expectOne('orders');
    componentInstance.shown.set(false);
    TestBed.tick();
    expect(request.cancelled).toBe(true);
  });

  it('runs the query again after a write and after a refresh of its table', async () => {
    const { stub, duckdb, fixture, text } = createOrders();
    stub.expectOne('orders').flush(emea);
    await fixture.whenStable();

    const write = duckdb.exec(sql`DELETE FROM orders WHERE id = ${1}`, {
      changes: ['orders'],
    });
    stub.expectOne('DELETE').flush();
    await write;
    TestBed.tick();
    stub.expectOne('SELECT').flush([emea[1]]);
    await fixture.whenStable();
    expect(text()).toBe('3');

    const refresh = duckdb.refresh('orders');
    stub.expectRefresh('orders').flush();
    await refresh;
    TestBed.tick();
    stub.expectOne('SELECT').flush(emea);
    await fixture.whenStable();
    expect(text()).toBe('13');
    stub.verify();
  });

  it('keeps the last rows with keepPrevious', async () => {
    const { stub } = setup();
    const region = signal('EMEA');
    const orders = TestBed.runInInjectionContext(() =>
      sqlResource<Order>(
        ({ sql }) => sql`FROM orders WHERE region = ${region()}`,
        { keepPrevious: true },
      ),
    );
    const settled = () => TestBed.inject(ApplicationRef).whenStable();
    TestBed.tick();
    stub.expectOne('orders').flush(emea);
    await settled();

    region.set('APAC');
    TestBed.tick();
    expect(orders.status()).toBe('loading');
    expect(orders.value()).toEqual(emea);
    stub.expectOne('orders').flush(apac);
    await settled();
    expect(orders.value()).toEqual(apac);
  });

  it('has a schema check the rows of the test', async () => {
    const { stub } = setup();
    const schema = plainStandardSchema<Order>((row) =>
      typeof (row as Order).id === 'number'
        ? { value: row as Order }
        : { issues: [{ message: 'not a number', path: ['id'] }] },
    );
    const orders = TestBed.runInInjectionContext(() =>
      sqlResource(sql`FROM orders`, schema),
    );
    TestBed.tick();
    stub.expectOne('orders').flush([{ id: '1', region: 'EMEA' }]);
    await TestBed.inject(ApplicationRef).whenStable();
    expect(orders.error()).toBeInstanceOf(SqlRowValidationError);
  });

  it('lets vi.waitFor() wait for a query that needs the answer to another', async () => {
    const { stub } = setup();
    const { chained } = TestBed.runInInjectionContext(() => {
      const first = sqlResource<Order>(sql`FROM orders LIMIT 1`);
      const chained = sqlResource(({ sql, chain }) => {
        const [order] = chain(first) ?? [];
        return order && sql`FROM regions WHERE name = ${order.region}`;
      });
      return { chained };
    });
    TestBed.tick();
    stub.expectNone('regions');
    stub.expectOne('orders').flush(emea);

    const request = await vi.waitFor(() => stub.expectOne('regions'));
    expect(request.query.params).toEqual(['EMEA']);
    request.flush([{ name: 'EMEA' }]);
    await TestBed.inject(ApplicationRef).whenStable();
    expect(chained.value()).toEqual([{ name: 'EMEA' }]);
  });

  it('explains with verify() why whenStable() did not end', async () => {
    const { stub, fixture } = createOrders();
    const first = await Promise.race([
      fixture.whenStable().then(() => 'stable'),
      new Promise((resolve) => setTimeout(resolve, 20, 'out of time')),
    ]);
    expect(first).toBe('out of time');
    expect(thrown(() => stub.verify())).toBe(
      `[ngx-duckkit] Expected no open queries, found 1:
- SELECT * FROM "orders" WHERE region = ? ['EMEA']
whenStable() waits for each that is not cancelled, so answer those first.`,
    );
  });

  it('replaces a provideDuckDB() that comes before it', async () => {
    const init = vi.fn();
    TestBed.configureTestingModule({
      providers: [provideDuckDB({ init }), provideDuckDBStub()],
    });
    const rows = TestBed.inject(DuckDB).query(sql`SELECT 1`);
    TestBed.inject(DuckDBTestingController).expectOne('SELECT 1').flush([]);
    await expect(rows).resolves.toEqual([]);
    expect(init).not.toHaveBeenCalled();
  });
});

describe('provideDuckDBStub() with DuckDB itself', () => {
  it('gives the rows as copies, and in any order', async () => {
    const { stub, duckdb } = setup();
    const first = duckdb.query<Order>(sql`FROM orders`);
    const second = duckdb.query(sql`FROM regions`);
    stub.expectOne('regions').flush([{ name: 'EMEA' }]);
    await expect(second).resolves.toEqual([{ name: 'EMEA' }]);

    stub.expectOne('orders').flush(emea);
    const rows = await first;
    expect(rows).toEqual(emea);
    rows[0].id = 0;
    expect(emea[0].id).toBe(1);
  });

  it('says what a query writes to', async () => {
    const { stub, duckdb } = setup();
    void duckdb.query(sql`FROM orders`);
    void duckdb.query(sql`DELETE FROM orders`, { changes: ['orders', 'log'] });
    const [read, write] = stub.match('orders');
    expect(read.changes).toEqual([]);
    expect(read.file).toBeUndefined();
    expect(write.changes).toEqual(['orders', 'log']);
  });

  it('gives nothing for exec(), whatever the test answers', async () => {
    const { stub, duckdb } = setup();
    const remove = sql`DELETE FROM orders WHERE id = ${1} RETURNING *`;
    const done = duckdb.exec(remove, { changes: ['orders'] });
    const request = stub.expectOne(remove);
    expect(request).toMatchObject({ changes: ['orders'], file: undefined });
    request.flush();
    await expect(done).resolves.toBeUndefined();
    expect(duckdb.tableVersion('orders')).toBe(1);

    const again = duckdb.exec(remove);
    stub.expectOne(remove).flush([emea[0]]);
    await expect(again).resolves.toBeUndefined();

    const failed = duckdb.exec(remove, { changes: ['orders'] });
    stub.expectOne(remove).error('Catalog Error: There is no table orders!');
    await expect(failed).rejects.toBeInstanceOf(SqlQueryError);
    expect(duckdb.tableVersion('orders')).toBe(1);
  });

  it('has queries run again when tables change elsewhere', async () => {
    const { stub } = setup();
    TestBed.createComponent(Orders);
    const flush = () => {
      TestBed.tick();
      stub.expectOne('orders').flush(emea);
    };
    flush();
    for (const tables of [['ORDERS'], undefined]) {
      await TestBed.inject(ApplicationRef).whenStable();
      stub.changeTables(tables);
      flush();
    }
    await TestBed.inject(ApplicationRef).whenStable();
    stub.changeTables(['others']);
    stub.changeTables([]);
    TestBed.tick();
    stub.expectNone('orders');
  });

  it('has the schema of query() check the rows of the test', async () => {
    const { stub, duckdb } = setup();
    const query = sql`FROM orders WHERE region = ${'EMEA'}`;
    const schema = plainStandardSchema<number>((row) =>
      typeof (row as Order).id === 'number'
        ? { value: (row as Order).id }
        : { issues: [{ message: 'not a number', path: ['id'] }] },
    );
    const ids = duckdb.query(query, schema, { changes: ['log'] });
    const request = stub.expectOne(query);
    expect(request.changes).toEqual(['log']);
    request.flush(emea);
    expectTypeOf(ids).toEqualTypeOf<Promise<number[]>>();
    await expect(ids).resolves.toEqual([1, 3]);

    const wrong = caught(duckdb.query(query, schema));
    stub.expectOne(query).flush([emea[0], { id: '3', region: 'EMEA' }]);
    const error = await wrong;
    expect(error).toBeInstanceOf(SqlRowValidationError);
    expect(error).toMatchObject({
      index: 1,
      query: { text: 'FROM orders WHERE region = ?', params: ['EMEA'] },
    });
  });

  it('gives the contents of a file for toFile()', async () => {
    const { stub, duckdb } = setup();
    const saved = duckdb.toFile(sql`FROM orders LIMIT ${1}`, 'orders.csv');
    const request = stub.expectOne((request) => request.file === 'orders.csv');
    expect(request.query).toMatchObject({
      text: 'FROM orders LIMIT ?',
      params: [1],
    });
    request.flush('id,region\n1,EMEA\n');

    const file = await saved;
    expect(file).toBeInstanceOf(File);
    expect(file.name).toBe('orders.csv');
    await expect(textOf(file)).resolves.toBe('id,region\n1,EMEA\n');
  });

  it('does not take rows for a file, nor text for rows, and then still waits', async () => {
    const { stub, duckdb } = setup();
    const file = duckdb.toFile(sql`FROM orders`, 'orders.csv');
    const rows = duckdb.query(sql`FROM regions`);
    const [first, second] = stub.match(/./);
    for (const answer of [() => first.flush([]), () => first.flush()])
      expect(thrown(answer)).toBe(
        '[ngx-duckkit] Cannot answer toFile("orders.csv"): FROM orders: flush() takes the contents of the file, such as its text.',
      );
    expect(thrown(() => second.flush('id'))).toBe(
      '[ngx-duckkit] Cannot answer FROM regions: flush() takes an array of rows.',
    );
    first.flush('id');
    second.flush();
    await expect(file).resolves.toBeInstanceOf(File);
    await expect(rows).resolves.toEqual([]);
  });

  it('follows the signal of a query', async () => {
    const { stub, duckdb } = setup();
    const aborted = duckdb.query(sql`FROM a`, { signal: AbortSignal.abort() });
    await expect(aborted).rejects.toThrow('aborted');
    stub.verify();
    expect(duckdb.status()).toBe('idle');

    const controller = new AbortController();
    const { signal } = controller;
    const calls = [
      duckdb.query(sql`FROM b`, { signal }),
      duckdb.query(sql`FROM b`, (row) => row, { signal }),
      duckdb.exec(sql`DELETE FROM b`, { signal }),
      duckdb.toFile(sql`FROM c`, 'c.csv', { signal }),
    ];
    const requests = stub.match(/./);
    const reason = new Error('Not needed any more');
    controller.abort(reason);
    expect(requests.map((request) => request.cancelled)).toEqual(
      calls.map(() => true),
    );
    for (const call of calls) await expect(call).rejects.toBe(reason);
  });

  it('refreshes any table, with its options', async () => {
    const { stub, duckdb } = setup();
    const refresh = duckdb.refresh('orders', { full: true });
    const request = stub.expectRefresh('Orders');
    expect(request).toMatchObject({ table: 'orders', options: { full: true } });
    expect(duckdb.tableVersion('orders')).toBe(0);
    request.flush();
    await expect(refresh).resolves.toBeUndefined();
    expect(duckdb.tableVersion('ORDERS')).toBe(1);
  });

  it('gives the refreshes of one table from the oldest to the newest', () => {
    const { stub, duckdb } = setup();
    void duckdb.refresh('orders');
    void duckdb.refresh('orders', { full: true });
    expect(stub.expectRefresh('orders').options).toEqual({});
    expect(thrown(() => stub.verify())).toContain('- refresh("orders")');
    expect(stub.expectRefresh('orders').options).toEqual({ full: true });
    stub.verify();
  });

  it('rejects what needs a real DuckDB, and says what to use', async () => {
    const { duckdb } = setup();
    const query = toSqlQuery('SELECT 1');
    for (const call of [
      duckdb.queryArrow(query),
      duckdb.database(),
      duckdb.connection(),
      duckdb.withSession(query, undefined, async () => 1),
    ])
      await expect(call).rejects.toThrow('Use provideDuckDBTesting()');
    expect(duckdb.status()).toBe('idle');
  });

  it('has no table of the rows of the app either, and says so in each query of it', async () => {
    setup();
    const { table, rows } = TestBed.runInInjectionContext(() => {
      const table = tableResource(() => emea);
      const rows = sqlResource(({ sql, chain }) => sql`FROM ${chain(table)}`);
      return { table, rows };
    });
    await TestBed.inject(ApplicationRef).whenStable();
    expect(table.error()?.message).toContain('Use provideDuckDBTesting()');
    expect(rows.status()).toBe('error');
  });
});

describe('an error from the test', () => {
  /** What the query rejects with, and the versions of the table that it writes to. */
  async function answer(
    reason: Parameters<
      ReturnType<DuckDBTestingController['expectOne']>['error']
    >[0],
    text = 'DELETE FROM orders',
  ) {
    const { stub, duckdb } = setup();
    const query = duckdb.query(toSqlQuery(text), { changes: ['orders'] });
    stub.expectOne(/./).error(reason);
    const error = await caught(query);
    return { duckdb, error, version: duckdb.tableVersion('orders') };
  }

  it('is text as DuckDB gives it', async () => {
    const { duckdb, error, version } = await answer('IO Error: No space left');
    expect(error).toBeInstanceOf(SqlQueryError);
    expect(error).toMatchObject({
      code: 'query-failed',
      kind: 'IO',
      message: 'IO Error: No space left',
      query: { text: 'DELETE FROM orders' },
      candidates: [],
    });
    expect(duckdb.status()).toBe('ready');
    expect(version).toBe(0);
  });

  it('has the fields of an object, and points at the place', async () => {
    const text = `SELECT 'zażółć 🦆',\n  nam FROM ducks`;
    const { error } = await answer(
      {
        kind: 'Binder',
        subtype: 'COLUMN_NOT_FOUND',
        message: 'Referenced column "nam" not found!',
        position: text.indexOf('nam'),
        identifier: 'nam',
        candidates: ['name', 'game'],
      },
      text,
    );
    expect(error).toMatchObject({
      kind: 'Binder',
      subtype: 'COLUMN_NOT_FOUND',
      message:
        'Binder Error: Referenced column "nam" not found!\n\nLINE 2:   nam FROM ducks\n          ^',
      position: text.indexOf('nam'),
      identifier: 'nam',
      candidates: ['name', 'game'],
    });
  });

  it('may have the kind and the message alone', async () => {
    const { error } = await answer({
      kind: 'Constraint',
      message: 'Duplicate key "1"',
      candidates: [],
    });
    expect(error).toMatchObject({
      kind: 'Constraint',
      message: 'Constraint Error: Duplicate key "1"',
      subtype: undefined,
      position: undefined,
      identifier: undefined,
      candidates: [],
    });
  });

  it('is any other error as it is', async () => {
    const reason = new Error('Something else');
    const { duckdb, error } = await answer(reason);
    expect(error).toBe(reason);
    expect(duckdb.status()).toBe('ready');
  });

  it('says that the tables changed when there were several statements', async () => {
    const text = 'DELETE FROM orders; SELECT nope';
    expect((await answer('Binder Error: nope', text)).version).toBe(1);
  });

  it('is the cause when a table does not refresh', async () => {
    const { stub, duckdb } = setup();
    const reason = new Error('offline');
    for (const answer of [reason, 'offline']) {
      const refresh = duckdb.refresh('orders');
      stub.expectRefresh('orders').error(answer);
      expect(await caught(refresh)).toMatchObject({
        code: 'refresh-failed',
        message: '[ngx-duckkit] The table "orders" did not refresh: offline',
        cause: reason,
      });
    }
    expect(duckdb.tableVersion('orders')).toBe(0);
    expect(duckdb.status()).toBe('ready');
  });

  it('maps error positions against query.text for parameterized and quoted-param queries', async () => {
    const { stub, duckdb } = setup();
    const paramQuery = sql`SELECT ${12345} AS n, ${'EMEA'} AS r,
  regio FROM orders`;
    const paramFailed = caught(duckdb.query(paramQuery));
    stub.expectOne('orders').error({
      kind: 'Binder',
      message: 'Referenced column "regio" not found!',
      position: paramQuery.text.indexOf('regio'),
    });
    const paramError = (await paramFailed) as SqlQueryError;
    expect(paramError.query).toBe(paramQuery);
    expect(paramError.position).toBe(paramQuery.text.indexOf('regio'));
    expect(paramError.message).toContain(
      'LINE 2:   regio FROM orders\n          ^',
    );

    const quotedQuery = sql`SELECT '${1}' AS s, nope`;
    const quotedFailed = caught(duckdb.query(quotedQuery));
    stub.expectOne('nope').error({
      kind: 'Binder',
      message: 'bad',
      position: quotedQuery.text.indexOf('nope'),
    });
    const quotedError = (await quotedFailed) as SqlQueryError;
    expect(quotedError.query).toBe(quotedQuery);
    expect(quotedError.position).toBe(quotedQuery.text.indexOf('nope'));

    const negFailed = caught(duckdb.query(toSqlQuery('SELECT 1')));
    stub.expectOne('SELECT 1').error({
      kind: 'Parser',
      message: 'start',
      position: -5,
    });
    expect(((await negFailed) as SqlQueryError).position).toBe(0);

    const farFailed = caught(duckdb.query(toSqlQuery('SELECT 1')));
    stub.expectOne('SELECT 1').error({
      kind: 'Parser',
      message: 'end',
      position: 999,
    });
    expect(((await farFailed) as SqlQueryError).position).toBe(
      'SELECT 1'.length,
    );
  });

  it('removes abort listeners from a reused AbortSignal after flush() and error()', async () => {
    const { stub, duckdb } = setup();
    const controller = new AbortController();
    const remove = vi.spyOn(controller.signal, 'removeEventListener');

    const ok = duckdb.query(sql`SELECT 1`, { signal: controller.signal });
    stub.expectOne('SELECT 1').flush([]);
    await ok;
    expect(remove).toHaveBeenCalledTimes(1);

    const bad = caught(
      duckdb.query(sql`SELECT 2`, { signal: controller.signal }),
    );
    stub.expectOne('SELECT 2').error('Binder Error: nope');
    await bad;
    expect(remove).toHaveBeenCalledTimes(2);
  });
});

describe('DuckDB.status() and DuckDB.error()', () => {
  it('are loading from the first query to the first answer, then ready', async () => {
    const { stub, duckdb } = setup();
    expect(duckdb.status()).toBe('idle');
    const first = caught(duckdb.query(sql`SELECT 1`));
    const second = duckdb.query(sql`SELECT 2`);
    expect(duckdb.status()).toBe('loading');
    stub.expectOne('SELECT 1').error('Binder Error: no');
    expect(duckdb.status()).toBe('ready');
    stub.expectOne('SELECT 2').flush([]);
    await Promise.all([first, second]);
    void duckdb.query(sql`SELECT 3`);
    expect(duckdb.status()).toBe('ready');
    expect(duckdb.error()).toBeUndefined();
  });

  it('may change in a computed(), which does not depend on them', () => {
    const { stub, duckdb } = setup();
    const query = vi.fn(() => duckdb.query(sql`SELECT 1`));
    const rows = computed(query);
    rows();
    stub.expectOne('SELECT 1').flush([]);
    expect(duckdb.status()).toBe('ready');
    rows();
    expect(query).toHaveBeenCalledOnce();
  });

  it('say that DuckDB did not start, until the next query starts it again', async () => {
    const { stub, duckdb } = setup();
    const query = caught(duckdb.query(sql`SELECT 1`, { changes: ['orders'] }));
    const refresh = caught(duckdb.refresh('orders'));
    // Found or not, it waits for DuckDB.
    const found = stub.expectOne('SELECT 1');
    stub.failStart('No network');

    const error = duckdb.error();
    expect(duckdb.status()).toBe('error');
    expect(error).toBeInstanceOf(DuckDBStartError);
    expect(error).toMatchObject({
      code: 'start-failed',
      message: 'No network',
      cause: new Error('No network'),
    });
    expect(await query).toBe(error);
    expect(await refresh).toBe(error);
    expect(duckdb.tableVersion('orders')).toBe(0);
    expect(thrown(() => found.flush([]))).toContain('has its answer already');
    stub.verify();

    const again = duckdb.query(sql`SELECT 1`);
    expect(duckdb.status()).toBe('loading');
    expect(duckdb.error()).toBeUndefined();
    stub.expectOne('SELECT 1').flush([]);
    await again;
    expect(duckdb.status()).toBe('ready');
  });

  it('keep a start error that has its own code', async () => {
    const { stub, duckdb } = setup();
    const query = caught(duckdb.query(sql`SELECT 1`));
    const reason = new DuckDBStartError('storage-in-use', 'In another tab');
    stub.failStart(reason);
    expect(await query).toBe(reason);
    expect(duckdb.error()).toBe(reason);
  });

  it.each(['while DuckDB starts', 'after it has started'])(
    'say that the worker failed %s',
    async (when) => {
      const { stub, duckdb } = setup();
      if (when.startsWith('after')) {
        const first = duckdb.query(sql`SELECT 0`);
        stub.expectOne('SELECT 0').flush([]);
        await first;
      }
      const read = caught(duckdb.query(sql`SELECT 1`));
      const write = caught(
        duckdb.query(sql`DELETE FROM orders`, { changes: ['orders'] }),
      );
      stub.failWorker('out of memory');

      const error = duckdb.error();
      expect(duckdb.status()).toBe('error');
      expect(error).toMatchObject({
        code: 'worker-failed',
        message: '[ngx-duckkit] The DuckDB worker failed: out of memory',
        cause: new Error('out of memory'),
      });
      expect(await read).toBe(error);
      expect(await write).toBe(error);
      // It may have done the write.
      expect(duckdb.tableVersion('orders')).toBe(1);

      void duckdb.query(sql`SELECT 1`);
      expect(duckdb.status()).toBe('loading');
      expect(duckdb.error()).toBeUndefined();
    },
  );

  it('follow an error of one query that says that DuckDB itself failed', async () => {
    const { stub, duckdb } = setup();
    const notStarted = new DuckDBStartError('start-failed', 'No network');
    const query = caught(duckdb.query(sql`SELECT 1`));
    const refresh = caught(duckdb.refresh('orders'));
    stub.expectOne('SELECT 1').error(notStarted);
    expect(duckdb.error()).toBe(notStarted);
    expect(await query).toBe(notStarted);
    expect(await refresh).toBe(notStarted);

    const failed = new DuckkitError('worker-failed', 'out of memory');
    const next = caught(duckdb.query(sql`SELECT 2`));
    const last = caught(duckdb.refresh('orders'));
    stub.expectRefresh('orders').error(failed);
    expect(duckdb.error()).toBe(failed);
    expect(await next).toBe(failed);
    expect(await last).toBe(failed);
  });

  it('have a reason also when the test gives none', () => {
    const { stub, duckdb } = setup();
    duckdb.query(sql`SELECT 1`).catch(() => undefined);
    stub.failStart();
    expect(duckdb.error()?.message).toContain('failStart()');
    duckdb.query(sql`SELECT 1`).catch(() => undefined);
    stub.failWorker();
    expect(duckdb.error()?.message).toContain('failWorker()');
  });

  it('do not fail at a time when DuckDB cannot', async () => {
    const { stub, duckdb } = setup();
    expect(thrown(() => stub.failStart())).toBe(
      '[ngx-duckkit] failStart() works while DuckDB.status() is loading, and it is idle. DuckDB starts with the first query, and has started once a query has its answer.',
    );
    expect(thrown(() => stub.failWorker())).toContain(
      'is loading or ready, and it is idle',
    );
    const query = duckdb.query(sql`SELECT 1`);
    stub.expectOne('SELECT 1').flush([]);
    await query;
    expect(thrown(() => stub.failStart())).toContain('and it is ready');
    stub.failWorker();
    expect(thrown(() => stub.failWorker())).toContain('and it is error');
  });
});

describe('DuckDB.download()', () => {
  it('is what the test sets, from the first query to the first answer', async () => {
    const { stub, duckdb } = setup();
    // As a component with a progress bar reads it.
    const percent = computed(() => {
      const { loaded = 0, total } = duckdb.download() ?? {};
      return total && (100 * loaded) / total;
    });
    const query = duckdb.query(sql`SELECT 1`);
    expect(duckdb.download()).toBeUndefined();
    stub.setDownload({ loaded: 1e6, total: undefined });
    expect(duckdb.download()).toEqual({ loaded: 1e6, total: undefined });
    expect(percent()).toBeUndefined();
    stub.setDownload({ loaded: 9e6, total: 36e6 });
    expect(percent()).toBe(25);
    // DuckDB goes on to start.
    stub.setDownload(undefined);
    expect(duckdb.download()).toBeUndefined();
    expect(duckdb.status()).toBe('loading');

    stub.setDownload({ loaded: 36e6, total: 36e6 });
    stub.expectOne('SELECT 1').flush([]);
    expect(duckdb.download()).toBeUndefined();
    await query;
  });

  it.each(['failStart', 'failWorker'] as const)(
    'ends with %s(), and begins anew',
    (fail) => {
      const { stub, duckdb } = setup();
      duckdb.query(sql`SELECT 1`).catch(() => undefined);
      stub.setDownload({ loaded: 9e6, total: 36e6 });
      stub[fail]('No network');
      expect(duckdb.download()).toBeUndefined();

      void duckdb.query(sql`SELECT 1`);
      expect(duckdb.download()).toBeUndefined();
      stub.setDownload({ loaded: 1e6, total: 36e6 });
      expect(duckdb.download()?.loaded).toBe(1e6);
    },
  );

  it('cannot be set at a time when DuckDB does not download', () => {
    const { stub, duckdb } = setup();
    const set = () => stub.setDownload({ loaded: 9e6, total: 36e6 });
    expect(thrown(set)).toContain(
      'setDownload() works while DuckDB.status() is loading, and it is idle.',
    );
    void duckdb.query(sql`SELECT 1`);
    stub.expectOne('SELECT 1').flush([]);
    expect(thrown(set)).toContain('and it is ready');
    expect(duckdb.download()).toBeUndefined();
  });
});

describe('DuckDBTestingController', () => {
  const date = new Date('2026-01-01T00:00:00Z');

  it('finds a query by a part of its SQL, however it is spaced', () => {
    const { stub, duckdb } = setup();
    void duckdb.query(sql`
      SELECT *
      FROM   orders`);
    expect(stub.match('from orders')).toEqual([]);
    expect(stub.match('* FROM orders')).toHaveLength(1);
    void duckdb.query(sql`SELECT * FROM orders`);
    expect(stub.match(` *\n FROM orders`)).toHaveLength(1);
  });

  it('finds a query by a regular expression, each time from the start', () => {
    const { stub, duckdb } = setup();
    void duckdb.query(sql`SELECT *
      FROM orders`);
    void duckdb.query(sql`SELECT * FROM orders`);
    const matching = /^SELECT \* FROM orders$/g;
    expect(stub.match(matching)).toHaveLength(2);
    expect(stub.match(matching)).toEqual([]);
  });

  it('finds a query by a function', () => {
    const { stub, duckdb } = setup();
    void duckdb.query(sql`SELECT ${1}`);
    void duckdb.query(sql`SELECT ${2}`);
    const request = stub.expectOne(({ query }) => query.params[0] === 2);
    expect(request.query.params).toEqual([2]);
  });

  it('finds a query by its SQL and its values', () => {
    const { stub, duckdb } = setup();
    const query = (region: string, id: unknown) => sql`
      FROM orders
      WHERE region = ${region} AND id = ${id as number}`;
    const values = [1, 1n, '1', true, null, date, new Date(date), undefined];
    for (const value of values) void duckdb.query(query('EMEA', value));
    stub.expectNone(query('APAC', 1));
    stub.expectNone(query("EMEA', '", 1));

    expect(stub.match(query('EMEA', date))).toHaveLength(2);
    for (const value of [1, 1n, '1', true, null, undefined])
      expect(stub.expectOne(query('EMEA', value)).query.params[1]).toEqual(
        value,
      );
    stub.verify();
  });

  it('says which queries are open when none matches, with their values', () => {
    const { stub, duckdb } = setup();
    void duckdb.query(
      sql`SELECT * FROM orders
        WHERE a IN ${[100, 'EMEA', "O'Hara", 10n]} AND b = ${date} AND c = ${null}`,
    );
    void duckdb.toFile(sql`FROM regions`, 'regions.csv');
    void duckdb.refresh('orders');
    const open = `
- SELECT * FROM orders WHERE a IN (?, ?, ?, ?) AND b = ? AND c = ? [100, 'EMEA', 'O''Hara', 10n, 2026-01-01T00:00:00.000Z, null]
- toFile("regions.csv"): FROM regions
- refresh("orders")`;
    const none = (what: string) =>
      `[ngx-duckkit] Expected ${what}, found none. Open are:${open}`;
    expect(thrown(() => stub.expectOne('FROM\n stock'))).toBe(
      none('one query that matches "FROM stock"'),
    );
    expect(thrown(() => stub.expectOne(/stock/i))).toBe(
      none('one query that matches /stock/i'),
    );
    expect(thrown(() => stub.expectOne(sql`FROM stock LIMIT ${1}`))).toBe(
      none('one query that matches FROM stock LIMIT ? [1]'),
    );
    expect(thrown(() => stub.expectOne(() => false))).toBe(
      none('one query that matches () => false'),
    );
    expect(thrown(() => stub.expectRefresh('stock'))).toBe(
      none('refresh("stock")'),
    );
  });

  it('says to call TestBed.tick() when nothing is open', () => {
    const { stub } = setup();
    TestBed.createComponent(Orders);
    expect(thrown(() => stub.expectOne('orders'))).toBe(
      '[ngx-duckkit] Expected one query that matches "orders", found none. Nothing is open. A component runs its queries when Angular checks it, so call TestBed.tick() first.',
    );
    TestBed.tick();
    expect(stub.expectOne('orders').cancelled).toBe(false);
  });

  it('leaves the queries open when it finds more than it should', () => {
    const { stub, component } = createOrders();
    component.region.set('APAC');
    TestBed.tick();
    const both = ` found 2:
- SELECT * FROM "orders" WHERE region = ? ['EMEA'] (cancelled)
- SELECT * FROM "orders" WHERE region = ? ['APAC']`;
    expect(thrown(() => stub.expectOne('orders'))).toBe(
      `[ngx-duckkit] Expected one query that matches "orders",${both}`,
    );
    expect(thrown(() => stub.expectNone('orders'))).toBe(
      `[ngx-duckkit] Expected no query that matches "orders",${both}`,
    );
    expect(thrown(() => stub.verify())).toContain(both);
    expect(stub.match('orders')).toHaveLength(2);
    stub.verify();
  });

  it('reports the cancelled ones with verify(), unless the test says not to', () => {
    const { stub, component } = createOrders();
    component.region.set('APAC');
    TestBed.tick();
    stub.expectOne((request) => !request.cancelled);
    expect(thrown(() => stub.verify())).toContain('found 1:');
    stub.verify({ ignoreCancelled: true });
  });

  it('answers a query once, and not when it was cancelled', async () => {
    const { stub, duckdb } = setup();
    const controller = new AbortController();
    const rows = duckdb.query(sql`SELECT 1`, { signal: controller.signal });
    const request = stub.expectOne('SELECT 1');
    request.flush([]);
    controller.abort();
    await expect(rows).resolves.toEqual([]);
    expect(request.cancelled).toBe(false);
    expect(thrown(() => request.error('no'))).toBe(
      '[ngx-duckkit] Cannot answer SELECT 1: it has its answer already.',
    );

    const next = new AbortController();
    duckdb.query(sql`SELECT 2`, next).catch(() => undefined);
    const cancelled = stub.expectOne('SELECT 2');
    next.abort();
    for (const answer of [
      () => cancelled.flush([]),
      () => cancelled.error('no'),
      () => cancelled.error(new DuckDBStartError('start-failed', 'no')),
    ])
      expect(thrown(answer)).toBe(
        '[ngx-duckkit] Cannot answer SELECT 2: it was cancelled.',
      );
    expect(duckdb.status()).toBe('ready');
  });
});

describe('when the injector is destroyed', () => {
  it('cancels what waits without rejecting it, and rejects what comes after', async () => {
    const child = createEnvironmentInjector(
      [provideDuckDBStub()],
      TestBed.inject(EnvironmentInjector),
    );
    const duckdb = child.get(DuckDB);
    const stub = child.get(DuckDBTestingController);
    const settled = vi.fn();
    // Without a catch(), as in a service: a rejection would fail the run of all tests.
    void duckdb.query(sql`SELECT 1`).finally(settled);
    void duckdb.refresh('orders').finally(settled);
    const request = stub.expectOne('SELECT 1');
    child.destroy();

    await new Promise((resolve) => setTimeout(resolve));
    expect(settled).not.toHaveBeenCalled();
    expect(request.cancelled).toBe(true);
    expect(stub.expectRefresh('orders').cancelled).toBe(true);
    for (const call of [
      duckdb.query(sql`SELECT 1`),
      duckdb.exec(sql`SELECT 1`),
      duckdb.toFile(sql`SELECT 1`, 'one.csv'),
      duckdb.refresh('orders'),
    ])
      expect(await caught(call)).toMatchObject({
        code: 'destroyed',
        message:
          '[ngx-duckkit] DuckDB was used after its injector was destroyed.',
      });
    stub.verify();
  });
});

describe('Uint8Array params and async schema abort', () => {
  it('distinguishes Uint8Array params from matching numbers in expectOne()', async () => {
    const { stub, duckdb } = setup();
    const bytes = new Uint8Array([1]);
    const rows = duckdb.query(sql`SELECT ${bytes} AS b`);
    expect(thrown(() => stub.expectOne(sql`SELECT ${1} AS b`))).toContain(
      'Uint8Array(1)',
    );
    const request = stub.expectOne(sql`SELECT ${bytes} AS b`);
    request.flush([{ b: bytes }]);
    await expect(rows).resolves.toEqual([{ b: bytes }]);
    stub.verify();
  });

  it('rejects immediately on abort during async schema parsing and cleans up listener on resolve', async () => {
    const { stub, duckdb } = setup();
    let release!: () => void;
    const abort = new AbortController();
    const addSpy = vi.spyOn(abort.signal, 'addEventListener');
    const removeSpy = vi.spyOn(abort.signal, 'removeEventListener');
    const schema = {
      '~standard': {
        version: 1 as const,
        vendor: 'test',
        validate: async (value: unknown) => {
          await new Promise<void>((resolve) => (release = resolve));
          return { value };
        },
      },
    };
    const running = duckdb.query(sql`SELECT 1 AS a`, schema, {
      signal: abort.signal,
    });
    stub.expectOne('SELECT 1 AS a').flush([{ a: 1 }]);
    await vi.waitUntil(() => release !== undefined);
    abort.abort(new Error('cancelled-schema'));
    await expect(running).rejects.toThrow('cancelled-schema');
    release();
    expect(removeSpy.mock.calls.length).toBeGreaterThanOrEqual(
      addSpy.mock.calls.length,
    );

    const okAbort = new AbortController();
    const okAdd = vi.spyOn(okAbort.signal, 'addEventListener');
    const okRemove = vi.spyOn(okAbort.signal, 'removeEventListener');
    const okSchema = {
      '~standard': {
        version: 1 as const,
        vendor: 'test',
        validate: async (value: unknown) => ({ value }),
      },
    };
    const okRunning = duckdb.query(sql`SELECT 2 AS a`, okSchema, {
      signal: okAbort.signal,
    });
    stub.expectOne('SELECT 2 AS a').flush([{ a: 2 }]);
    await expect(okRunning).resolves.toEqual([{ a: 2 }]);
    expect(okRemove.mock.calls.length).toBe(okAdd.mock.calls.length);
    stub.verify();
  });

  it('tracks schema-qualified tables separately from main in stub', async () => {
    const { stub } = setup();
    const main = TestBed.runInInjectionContext(() =>
      sqlResource(({ sql, table }) => sql`FROM ${table('orders')}`),
    );
    const analytics = TestBed.runInInjectionContext(() =>
      sqlResource(
        ({ sql, table }) => sql`FROM ${table('analytics', 'orders')}`,
      ),
    );
    TestBed.tick();
    stub.expectOne('FROM "orders"').flush([{ id: 1 }]);
    stub.expectOne('FROM "analytics"."orders"').flush([{ id: 10 }]);
    await TestBed.inject(ApplicationRef).whenStable();
    expect(main.isLoading()).toBe(false);
    expect(analytics.isLoading()).toBe(false);

    stub.changeTables([['analytics', 'orders']]);
    TestBed.tick();
    stub.expectNone('FROM "orders"');
    stub.expectOne('FROM "analytics"."orders"').flush([{ id: 10 }, { id: 20 }]);

    stub.changeTables([['main', 'orders']]);
    TestBed.tick();
    stub.expectOne('FROM "orders"').flush([{ id: 2 }]);
    stub.expectNone('FROM "analytics"."orders"');
    stub.verify();
  });

  it('does not bump changes when a single failing statement has a semicolon in a string', async () => {
    const { stub, duckdb } = setup();
    const failed = caught(
      duckdb.exec(sql`INSERT INTO notes VALUES (1, 'a; b')`, {
        changes: ['notes'],
      }),
    );
    stub.expectOne('INSERT INTO notes').error('Constraint Error: dup');
    await failed;
    expect(duckdb.tableVersion('notes')).toBe(0);
    stub.verify();
  });

  it('tracks isRefreshing and lastLoadedAt on stub refreshes and supports notifyChanged', async () => {
    const { stub, duckdb } = setup();
    const refreshing = duckdb.isRefreshing('orders');
    const loadedAt = duckdb.lastLoadedAt('orders');
    expect(refreshing()).toBe(false);
    expect(loadedAt()).toBeUndefined();

    const r1 = duckdb.refresh('orders');
    const r2 = duckdb.refresh('orders');
    expect(refreshing()).toBe(true);
    stub.expectRefresh('orders').flush();
    await r1;
    expect(refreshing()).toBe(true);
    expect(typeof loadedAt()).toBe('number');
    stub.expectRefresh('orders').error('nope');
    await expect(r2).rejects.toMatchObject({ code: 'refresh-failed' });
    expect(refreshing()).toBe(false);

    const before = duckdb.tableVersion('orders');
    duckdb.notifyChanged(['orders']);
    expect(duckdb.tableVersion('orders')).toBe(before + 1);
    await expect(duckdb.transaction(async () => 1)).rejects.toThrow(
      'provideDuckDBTesting',
    );
    stub.verify();
  });
});
