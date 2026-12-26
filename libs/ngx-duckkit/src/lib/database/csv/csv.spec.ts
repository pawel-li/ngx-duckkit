import {
  ApplicationRef,
  ErrorHandler,
  InjectionToken,
  inject,
} from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { nodeDuckDB, startBlockingDuckDB } from '../../../testing/node-duckdb';
import { sql, toSqlQuery } from '../../core/sql/sql';
import { tableResource } from '../../resource/table-resource/table-resource';
import { TableResourceOptions } from '../../resource/table-resource/types';
import { DuckDB, provideDuckDB } from '../duckdb/duckdb';
import { DuckDBTableFile } from '../files/types';
import { incremental } from '../incremental/incremental';
import { DuckDBTableOptions } from '../tables/types';
import { CSV_OPTIONS, TOLD_ROWS } from './constants';
import { decodeCsv, readCsv, withTypes } from './csv';
import { CsvOptions, RejectedRows } from './types';

/** Those of Polish in Windows-1250, which are other letters in Latin-1. */
const POLISH: Record<string, number> = {
  Ł: 0xa3,
  ó: 0xf3,
  ź: 0x9f,
  ń: 0xf1,
  Ż: 0xaf,
  ś: 0x9c,
  ą: 0xb9,
};
const windows1250 = (text: string) =>
  Uint8Array.from(text, (char) => POLISH[char] ?? char.charCodeAt(0));
const utf8 = (text: string) => new TextEncoder().encode(text);

const HEADER = 'id;miasto;kwota;dzien\n';
const GOOD = `${HEADER}1;Łódź;1.234,50;31.12.2025\n2;Gdańsk;3,5;01.02.2026\n`;
const BROKEN = `${GOOD}3;Żory;brak;02.02.2026\n4;Kraków;7,25;03.02.2026;x\n5;Śrem;8,75;04.02.2026\n`;

const EUROPEAN = {
  delim: ';',
  decimal_separator: ',',
  thousands: '.',
  dateformat: '%d.%m.%Y',
} satisfies CsvOptions;

const LODZ = { id: 1, miasto: 'Łódź', kwota: 1234.5, dzien: '2025-12-31' };
const GDANSK = { id: 2, miasto: 'Gdańsk', kwota: 3.5, dzien: '2026-02-01' };

describe('CSV options', () => {
  let blocking: Awaited<ReturnType<typeof startBlockingDuckDB>>;

  beforeAll(async () => {
    blocking = await startBlockingDuckDB();
  });
  beforeEach(() => blocking.reset());

  /** A table `ceny` whose loader gives each of `files` in turn. */
  function setup(
    files: readonly (Uint8Array | string)[],
    options: Partial<DuckDBTableOptions>,
    format: DuckDBTableFile['format'] = 'csv',
  ) {
    const { db, calls } = nodeDuckDB(blocking);
    const errors: unknown[] = [];
    let i = 0;
    TestBed.configureTestingModule({
      providers: [
        {
          provide: ErrorHandler,
          useValue: { handleError: (error: unknown) => errors.push(error) },
        },
        provideDuckDB({
          instantiate: async () => db,
          tables: {
            ceny: {
              source: async () => {
                const file = files[i++];
                const data = typeof file === 'string' ? utf8(file) : file;
                return { data, format };
              },
              ...options,
            },
          },
        }),
      ],
    });
    const duckdb = TestBed.inject(DuckDB);
    return {
      duckdb,
      calls,
      errors,
      refresh: () => duckdb.refresh('ceny'),
      rows: () =>
        duckdb.query(
          sql`SELECT * REPLACE (dzien::VARCHAR AS dzien) FROM ceny ORDER BY id`,
        ),
      types: async () =>
        (await duckdb.query(sql`DESCRIBE ceny`)).map(
          (column) => column['column_type'],
        ),
    };
  }

  const tablesLeft = () =>
    TestBed.inject(DuckDB).query(
      sql`SELECT table_name AS name FROM duckdb_tables() WHERE table_name <> 'ceny'`,
    );

  describe('as arguments of read_csv()', () => {
    const text = (options: CsvOptions) => readCsv('f', options).text;

    it('writes values as literals', () => {
      expect(
        text({
          delim: "';--",
          header: true,
          skip: 2,
          nullstr: ['', "n'a"],
          types: { "a'b": 'DECIMAL(10, 2)' },
          sample_size: -1,
        }),
      ).toBe(
        `read_csv('f', delim = ''';--', header = true, skip = 2, nullstr = ['', 'n''a'], types = {'a''b': 'DECIMAL(10, 2)'}, sample_size = (-1))`,
      );
    });

    it('leaves out what is not given', () => {
      expect(text({ delim: undefined, types: {} })).toBe(`read_csv('f')`);
    });

    it('refuses a name that is no option', () => {
      const wrong = { "delim = ';') --": 1 } as CsvOptions;
      expect(() => text(wrong)).toThrow('is no option for a CSV file');
      expect(() => text({ toString: 1 } as unknown as CsvOptions)).toThrow(
        '"toString" is no option',
      );
    });

    it('refuses types next to columns, on which DuckDB fails', () => {
      expect(() =>
        text({ types: { a: 'DATE' }, columns: { a: 'DATE' } }),
      ).toThrow('not both');
    });

    it('refuses function and symbol option values', () => {
      expect(() => text({ delim: (() => ',') as unknown as string })).toThrow(
        TypeError,
      );
      expect(() => text({ delim: Symbol(',') as unknown as string })).toThrow(
        TypeError,
      );
    });

    it('has only names that DuckDB knows', async () => {
      const { duckdb } = setup([GOOD], { csv: EUROPEAN });
      const [{ names }] = await duckdb.query<{ names: string[] }>(
        sql`SELECT parameters AS names FROM duckdb_functions() WHERE function_name = 'read_csv' LIMIT 1`,
      );
      expect(names).toEqual(expect.arrayContaining(Object.keys(CSV_OPTIONS)));
    });

    it('works in SQL of the app', async () => {
      const { duckdb } = setup([GOOD], { csv: EUROPEAN });
      blocking.registerFileBuffer("it's ?.csv", utf8('a;b\n1;2,5\n'));
      const file = readCsv("it's ?.csv", {
        delim: ';',
        decimal_separator: ',',
      });
      await expect(
        duckdb.query(sql`SELECT b FROM ${file} WHERE a = ${1}`),
      ).resolves.toEqual([{ b: 2.5 }]);
    });

    it('replaces a type also when its name is in another case', () => {
      const types = { a: 'DATE', B: 'DATE' };
      expect(withTypes({ types }, { b: 'TIME', c: 'TIME' })).toEqual({
        types: { a: 'DATE', B: 'TIME', c: 'TIME' },
      });
      expect(withTypes({ columns: types }, { A: 'TIME' })).toEqual({
        columns: { a: 'TIME', B: 'DATE' },
      });
    });
  });

  describe('of tables', () => {
    it('reads a European file, also in Windows-1250', async () => {
      const { rows, types } = setup([windows1250(GOOD)], {
        csv: { ...EUROPEAN, encoding: 'windows-1250' },
      });
      await expect(rows()).resolves.toEqual([LODZ, GDANSK]);
      await expect(types()).resolves.toEqual([
        ...['BIGINT', 'VARCHAR', 'DOUBLE', 'DATE'],
      ]);
    });

    it.each([
      [
        'utf-16',
        (text: string) => {
          const units = Uint16Array.from(`\ufeff${text}`, (char) =>
            char.charCodeAt(0),
          );
          return new Uint8Array(units.buffer);
        },
      ],
      [
        'latin-1',
        (text: string) => Uint8Array.from(text, (char) => char.charCodeAt(0)),
      ],
    ])('has DuckDB itself read %s', async (encoding, encode) => {
      const { duckdb } = setup([encode('name\nMünchen\n')], {
        csv: { encoding, header: true },
      });
      await expect(duckdb.query(sql`FROM ceny`)).resolves.toEqual([
        { name: 'München' },
      ]);
    });

    it.each<[string, Partial<DuckDBTableOptions>, string]>([
      [
        'an option that does not exist',
        { csv: { separator: ';' } as CsvOptions },
        '"separator" is no option',
      ],
      [
        'an encoding that nobody knows',
        { csv: { encoding: 'klingon' } },
        'there is no encoding "klingon"',
      ],
      [
        'another encoding of a compressed file',
        { csv: { encoding: 'windows-1250', compression: 'gzip' } },
        'a compressed file',
      ],
      [
        'another encoding for a file that DuckDB downloads',
        { source: 'https://x.test/a.csv', csv: { encoding: 'windows-1250' } },
        'fromHttp()',
      ],
      [
        'a file that is not CSV',
        { source: 'https://x.test/a.parquet', csv: {} },
        '`csv` is for CSV files, and this one is parquet',
      ],
    ])('names the table for %s', async (_, options, message) => {
      vi.stubGlobal('fetch', async () => new Response('a'));
      const { rows } = setup([GOOD], options);
      const failed = rows();
      await expect(failed).rejects.toThrow(message);
      await expect(failed).rejects.toThrow('The table "ceny" did not load');
      vi.unstubAllGlobals();
    });

    it('tells which rows were left out, and leaves nothing behind', async () => {
      const told: RejectedRows[] = [];
      const { rows, refresh, calls } = setup([BROKEN, GOOD], {
        csv: { ...EUROPEAN, types: { kwota: 'DOUBLE' }, ignore_errors: true },
        onRejectedRows: (rejected) => told.push(rejected),
      });
      expect((await rows()).map((row) => row['id'])).toEqual([1, 2, 5]);
      expect(told).toEqual([
        {
          count: 2,
          first: [
            {
              line: 4,
              column: 'kwota',
              reason: expect.stringContaining(
                'Could not convert string "brak"',
              ),
              text: '3;Żory;brak;02.02.2026',
            },
            {
              line: 5,
              reason: expect.stringContaining('Expected Number of Columns: 4'),
              text: '4;Kraków;7,25;03.02.2026;x',
            },
          ],
        },
      ]);
      await expect(tablesLeft()).resolves.toEqual([]);

      await refresh();
      expect(told[1]).toEqual({ count: 0, first: [] });
      await expect(tablesLeft()).resolves.toEqual([]);
      expect(calls.files.size).toBe(0);
    });

    it('counts each row once, and tells of the first ones only', async () => {
      const told: RejectedRows[] = [];
      const short = Array.from({ length: 25 }, () => '9\n').join('');
      const { rows } = setup([`${GOOD}${short}`], {
        csv: { ...EUROPEAN, ignore_errors: true },
        onRejectedRows: (rejected) => told.push(rejected),
      });
      await expect(rows()).resolves.toHaveLength(2);
      expect(told[0].count).toBe(25);
      expect(told[0].first.map((row) => row.line)).toEqual(
        Array.from({ length: TOLD_ROWS }, (_, i) => i + 4),
      );
    });

    it('calls the app where it can inject, and goes on when it throws', async () => {
      const TOKEN = new InjectionToken('', { factory: () => 'injected' });
      const { rows, errors } = setup([BROKEN], {
        csv: { ...EUROPEAN, ignore_errors: true },
        onRejectedRows: () => {
          throw inject(TOKEN);
        },
      });
      await expect(rows()).resolves.toHaveLength(4);
      expect(errors).toEqual(['injected']);
    });

    it('fails for a broken row without ignore_errors', async () => {
      const { rows } = setup([BROKEN], {
        csv: { ...EUROPEAN, types: { kwota: 'DOUBLE' } },
      });
      await expect(rows()).rejects.toThrow('did not load');
    });
  });

  describe('of refresh()', () => {
    const more = (kwota: string) =>
      windows1250(`${GOOD}3;Żory;${kwota};03.02.2026\n`);
    const csv = { ...EUROPEAN, encoding: 'windows-1250' };

    it('reads the newer file with them', async () => {
      const { rows, refresh } = setup([windows1250(GOOD), more('0,1')], {
        csv,
      });
      await rows();
      await refresh();
      await expect(rows()).resolves.toEqual([
        LODZ,
        GDANSK,
        { id: 3, miasto: 'Żory', kwota: 0.1, dzien: '2026-02-03' },
      ]);
    });

    it('keeps the types, and says which value does not fit', async () => {
      const { rows, refresh } = setup([windows1250(GOOD), more('brak')], {
        csv,
      });
      await rows();
      await expect(refresh()).rejects.toThrow('"brak"');
      await expect(rows()).resolves.toEqual([LODZ, GDANSK]);
    });

    it('leaves out a row that does not fit with ignore_errors, and tells', async () => {
      const told: RejectedRows[] = [];
      const { rows, refresh, types } = setup(
        [windows1250(GOOD), more('brak')],
        {
          csv: { ...csv, ignore_errors: true },
          onRejectedRows: (rejected) => told.push(rejected),
        },
      );
      await rows();
      const before = await types();
      await refresh();
      // The decimal commas of the others are read as before.
      await expect(rows()).resolves.toEqual([LODZ, GDANSK]);
      await expect(types()).resolves.toEqual(before);
      expect(told.map(({ count }) => count)).toEqual([0, 1]);
      expect(told[1].first[0]).toMatchObject({ line: 4, column: 'kwota' });
    });

    it('does not round in a column of whole numbers', async () => {
      const file = (n: string) => `id;n\n1;5\n2;${n}\n3;x\n`;
      const { duckdb, refresh } = setup(['id;n\n1;5\n', file('7,5')], {
        csv: { ...EUROPEAN, ignore_errors: true },
        onRejectedRows: () => undefined,
      });
      await duckdb.query(sql`FROM ceny`);
      await expect(refresh()).rejects.toThrow('has whole numbers');
      await expect(tablesLeft()).resolves.toEqual([]);
    });

    it('reads large whole numbers as they are, next to a row that it leaves out', async () => {
      const { duckdb, refresh, types } = setup(
        ['id;n\n1;5\n', 'id;n\n1;9007199254740993\n2;x\n'],
        { csv: { delim: ';', ignore_errors: true } },
      );
      await duckdb.query(sql`FROM ceny`);
      await refresh();
      await expect(
        duckdb.query(sql`SELECT n::VARCHAR AS n FROM ceny`),
      ).resolves.toEqual([{ n: '9007199254740993' }]);
      await expect(types()).resolves.toEqual(['BIGINT', 'BIGINT']);
    });

    it('leaves the types alone that the app gives', async () => {
      const { duckdb, refresh, types } = setup(['a;b\n1;2\n', 'a;b\nx;y\n'], {
        csv: { delim: ';', header: true, all_varchar: true },
      });
      await duckdb.query(sql`FROM ceny`);
      await refresh();
      await expect(types()).resolves.toEqual(['VARCHAR', 'VARCHAR']);
    });
  });

  describe('of incremental()', () => {
    const csv = {
      ...EUROPEAN,
      encoding: 'windows-1250',
      ignore_errors: true,
      types: { kwota: 'DOUBLE' },
    };
    const changesOf = (data: Uint8Array, format: DuckDBTableFile['format']) =>
      incremental({
        key: 'id',
        version: 'id',
        changes: () => async () => ({ data, format }),
      });

    it('reads the changes with them, and tells which were left out', async () => {
      const told: RejectedRows[] = [];
      // The second column has only digits here, and is text in the table.
      const changes = `${HEADER}2;007;4,5;01.02.2026\n3;008;brak;02.02.2026\n4;009;1.000,25;03.02.2026\n`;
      const { rows, refresh } = setup([windows1250(GOOD)], {
        csv,
        onRejectedRows: (rejected) => told.push(rejected),
        incremental: changesOf(windows1250(changes), 'csv'),
      });
      await rows();
      await refresh();
      await expect(rows()).resolves.toEqual([
        LODZ,
        { id: 2, miasto: '007', kwota: 4.5, dzien: '2026-02-01' },
        { id: 4, miasto: '009', kwota: 1000.25, dzien: '2026-02-03' },
      ]);
      expect(told.map(({ count }) => count)).toEqual([0, 1]);
      expect(told[1].first[0]).toMatchObject({ line: 3, column: 'kwota' });
      await expect(tablesLeft()).resolves.toEqual([]);
    });

    it('takes changes in JSON for a table from a CSV file', async () => {
      const told: RejectedRows[] = [];
      const change = [
        { id: 2, miasto: 'Żnin', kwota: 9.5, dzien: '2026-02-01' },
      ];
      const { rows, refresh } = setup([windows1250(GOOD)], {
        csv,
        onRejectedRows: (rejected) => told.push(rejected),
        incremental: changesOf(utf8(JSON.stringify(change)), 'json'),
      });
      await rows();
      await refresh();
      await expect(rows()).resolves.toEqual([LODZ, ...change]);
      expect(told).toHaveLength(1);
    }, 30_000);

    it('drops rejects tables when incremental merge fails on a NULL key', async () => {
      const badChanges = `${HEADER};bad;1,0;02.02.2026\n`;
      const { rows, refresh } = setup([windows1250(GOOD)], {
        csv,
        onRejectedRows: () => undefined,
        incremental: changesOf(windows1250(badChanges), 'csv'),
      });
      await rows();
      await expect(refresh()).rejects.toThrow();
      await expect(tablesLeft()).resolves.toEqual([]);
    });
  });

  describe('of tableResource()', () => {
    async function open(file: File, options: TableResourceOptions) {
      const { db, calls } = nodeDuckDB(blocking);
      TestBed.configureTestingModule({
        providers: [provideDuckDB({ instantiate: async () => db })],
      });
      const table = TestBed.runInInjectionContext(() =>
        tableResource(() => file, options),
      );
      TestBed.tick();
      await TestBed.inject(ApplicationRef).whenStable();
      const rows = () =>
        TestBed.inject(DuckDB).query(
          sql`SELECT id, kwota FROM ${table.value() ?? toSqlQuery('none')}`,
        );
      return { table, rows, calls };
    }

    it('reads a picked file with them, and tells which rows were left out', async () => {
      const told: RejectedRows[] = [];
      const { rows, calls } = await open(new File([BROKEN], 'ceny.csv'), {
        csv: { ...EUROPEAN, types: { kwota: 'DOUBLE' }, ignore_errors: true },
        onRejectedRows: (rejected) => told.push(rejected),
      });
      await expect(rows()).resolves.toEqual([
        { id: 1, kwota: 1234.5 },
        { id: 2, kwota: 3.5 },
        { id: 5, kwota: 8.75 },
      ]);
      expect(told.map(({ count }) => count)).toEqual([2]);
      expect(calls.files.size).toBe(0);
      const left = await TestBed.inject(DuckDB).query(
        sql`SELECT table_name FROM duckdb_tables()`,
      );
      expect(left).toHaveLength(1);
    });

    it('reads a file of another kind without them', async () => {
      const told = vi.fn();
      const { rows } = await open(
        new File(['[{"id": 1, "kwota": 2.5}]'], 'ceny.json'),
        { csv: { delim: ';', ignore_errors: true }, onRejectedRows: told },
      );
      await expect(rows()).resolves.toEqual([{ id: 1, kwota: 2.5 }]);
      expect(told).not.toHaveBeenCalled();
    }, 30_000);

    it('makes a view with them, but not one that would hide what it leaves out', async () => {
      const file = new File([GOOD], 'ceny.csv');
      const { rows } = await open(file, { csv: EUROPEAN, view: true });
      await expect(rows()).resolves.toHaveLength(2);

      const hiding = TestBed.runInInjectionContext(() =>
        tableResource(() => file, {
          view: true,
          csv: { ignore_errors: true },
          onRejectedRows: () => undefined,
        }),
      );
      TestBed.tick();
      await TestBed.inject(ApplicationRef).whenStable();
      expect(hiding.error()?.message).toContain('a view cannot tell');
    });

    it('names the file for an encoding that needs it in memory', async () => {
      const { table } = await open(new File([GOOD], 'ceny.csv'), {
        csv: { encoding: 'windows-1250' },
      });
      expect(table.error()?.message).toContain('cannot read "ceny.csv"');
      expect(table.error()?.message).toContain('TextDecoder');
    });
  });

  it('decodes only CSV', () => {
    const file = { data: utf8('[]'), format: 'json' } as const;
    expect(decodeCsv(file, { encoding: 'windows-1250' }).file).toBe(file);
  });
});
