import { EMPTY_LIST } from './constants';
import { sqlLiteral } from './literals';
import { sql } from './sql';

// What DuckDB makes of them is in values.spec.ts, beside the DuckDB service.
describe('sqlLiteral', () => {
  it.each([
    ['EMEA', "'EMEA'"],
    ["x'; DROP TABLE users; --", "'x''; DROP TABLE users; --'"],
    ['', "''"],
    ['$1 ? \\d $&', "'$1 ? \\d $&'"],
    // A path has to be in quotes, and one from a Mac can have such a space.
    ['5\u202fPM.csv', "'5\u202fPM.csv'"],
    ['a\0b', "decode(from_base64('YQBi'))"],
    [5, '5'],
    [-5, '(-5)'],
    [0.5, '5e-1'],
    [2n ** 64n, '18446744073709551616'],
    [true, 'true'],
    [null, 'NULL'],
    [undefined, 'NULL'],
    [NaN, 'NULL'],
    [Infinity, "'Infinity'"],
    [-Infinity, "'-Infinity'"],
    ['a\ud800b', "'a\ufffdb'"],
    [2n ** 128n, `'${2n ** 128n}'`],
    [new Date(0), "'1970-01-01T00:00:00.000Z'"],
    [{ toJSON: () => '2026-01-01' } as unknown as Date, "'2026-01-01'"],
    [new Uint8Array([255]), "from_base64('/w==')"],
    [['?', 1, null], "('?', 1, NULL)"],
    [[], EMPTY_LIST],
  ])('writes %s as %s', (value, text) => {
    expect(sqlLiteral(value)).toMatchObject({ text, params: [] });
  });

  it('nests in the sql tag, next to values', () => {
    expect(
      sql`SELECT ${sqlLiteral('?')}, ${'a'}, ${sqlLiteral(1)}`,
    ).toMatchObject({ text: "SELECT '?', ?, 1", params: ['a'] });
  });

  it('refuses what the tag does', () => {
    const wrong: unknown[] = [
      { id: 1 },
      { toJSON: 'nope' },
      Symbol('x'),
      new Date(NaN),
      () => 1,
      [[1]],
    ];
    for (const value of wrong)
      expect(() => sqlLiteral(value as string)).toThrow(TypeError);
  });
});
