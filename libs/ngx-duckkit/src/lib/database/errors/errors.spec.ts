import { DUCKKIT_ERROR_CODE } from '../../core/errors/constants';
import { DuckkitError } from '../../core/errors/errors';
import { SqlResultError, isSqlResultError } from '../../core/rows/errors';
import {
  SqlRowValidationError,
  isSqlRowValidationError,
} from '../../core/schema/errors';
import { sql, toSqlQuery } from '../../core/sql/sql';
import {
  DuckDBStartError,
  SqlQueryError,
  isDuckDBStartError,
  isDuckkitError,
  isSqlQueryError,
  reasonOf,
} from './errors';

describe('reasonOf', () => {
  it('leaves a message that DuckDB wrote as it is', () => {
    const message =
      "Extension Autoloading Error: An error occurred while trying to automatically install the required extension 'json':\nExtension https://extensions.duckdb.org/v1.5.4/wasm_eh/json.duckdb_extension.wasm is not available";
    expect(reasonOf(new Error(message))).toBe(message);
  });

  // As Chromium and Safari word them. Firefox gives DuckDB's own message.
  it.each([
    'table index is out of bounds',
    'index out of bounds',
    "Out of bounds call_indirect (evaluating 'u(..._)')",
    'null function or function signature mismatch',
  ])('says what WebAssembly means by "%s"', (message) => {
    expect(reasonOf(new WebAssembly.RuntimeError(message))).toMatch(
      /extensions did not download.*Parquet, JSON or time zones.*works once that does.*`extensions` in provideDuckDB/s,
    );
  });

  it('says what may not have downloaded when Safari only says that something did not', () => {
    const reason = reasonOf(new Error(' A network error occurred.'));
    expect(reason).toMatch(/^A network error occurred\.\n\nDuckDB could not/);
  });

  it('adds nothing to other failures inside WebAssembly', () => {
    for (const message of ['unreachable', 'memory access out of bounds'])
      expect(reasonOf(new WebAssembly.RuntimeError(message))).toBe(message);
  });

  it('takes what is not an Error', () => {
    expect(reasonOf('offline')).toBe('offline');
    expect(reasonOf(undefined)).toBe('undefined');
  });
});

describe('SqlQueryError', () => {
  it('keeps the error of WebAssembly as its cause, and explains it', () => {
    const cause = new WebAssembly.RuntimeError('table index is out of bounds');
    const query = toSqlQuery("FROM read_parquet('ducks.parquet')");
    const error = new SqlQueryError(query, cause);
    expect(error).toMatchObject({ code: 'query-failed', cause, query });
    expect(error.message).toContain('one of its extensions did not download');
    expect(error.kind).toBeUndefined();
    expect(error.position).toBeUndefined();
  });

  it('points at line 1, column 0 when position is 0 and text starts with a newline', () => {
    const query = toSqlQuery('\nSELECT 1');
    const cause = new Error(
      JSON.stringify({
        exception_type: 'Parser',
        exception_message: 'syntax error',
        position: '0',
      }),
    );
    const error = new SqlQueryError(query, cause);
    expect(error.position).toBe(0);
    expect(error.message).toBe(
      'Parser Error: syntax error\n\nLINE 1: \n        ^',
    );
  });

  it('does not throw when mapping a position for a query with a quoted parameter', () => {
    const query = sql`SELECT '${1}'`;
    const cause = new Error(
      JSON.stringify({
        exception_type: 'Parser',
        exception_message: 'syntax error',
        position: '5',
      }),
    );
    const error = new SqlQueryError(query, cause);
    expect(error.position).toBeUndefined();
    expect(error.message).toBe('Parser Error: syntax error');
  });

  it('clamps an out-of-range pointer position to the end of the text', () => {
    const query = toSqlQuery('SELECT 1');
    const cause = new Error(
      JSON.stringify({
        exception_type: 'Parser',
        exception_message: 'syntax error',
        position: '999',
      }),
    );
    const error = new SqlQueryError(query, cause);
    expect(error.position).toBe(query.text.length);
    expect(error.message).toBe(
      'Parser Error: syntax error\n\nLINE 1: SELECT 1\n                ^',
    );
  });
});

describe('cross-realm error guards and discriminated union narrowing', () => {
  it('identifies each subclass and narrows isDuckkitError() by code', () => {
    const queryErr = new SqlQueryError(
      toSqlQuery('SELECT bad'),
      new Error('Parser Error: bad'),
    );
    const resultErr = new SqlResultError(
      DUCKKIT_ERROR_CODE.DUPLICATE_COLUMNS,
      ['a'],
      'dup',
    );
    const validationErr = new SqlRowValidationError(
      [{ message: 'bad' }],
      0,
      toSqlQuery('SELECT 1'),
    );
    const startErr = new DuckDBStartError(
      DUCKKIT_ERROR_CODE.START_FAILED,
      'boom',
    );
    const plainErr = new DuckkitError(DUCKKIT_ERROR_CODE.DESTROYED, 'gone');

    expect(isSqlQueryError(queryErr)).toBe(true);
    expect(isSqlQueryError(resultErr)).toBe(false);
    expect(isSqlResultError(resultErr)).toBe(true);
    expect(isSqlResultError(queryErr)).toBe(false);
    expect(isSqlRowValidationError(validationErr)).toBe(true);
    expect(isSqlRowValidationError(plainErr)).toBe(false);
    expect(isDuckDBStartError(startErr)).toBe(true);
    expect(isDuckDBStartError(plainErr)).toBe(false);

    const unknownErr: unknown = queryErr;
    if (isDuckkitError(unknownErr)) {
      if (unknownErr.code === DUCKKIT_ERROR_CODE.QUERY_FAILED) {
        expectTypeOf(unknownErr).toEqualTypeOf<SqlQueryError>();
        expect(unknownErr.candidates).toEqual([]);
      } else if (unknownErr.code === DUCKKIT_ERROR_CODE.ROW_INVALID) {
        expectTypeOf(unknownErr).toEqualTypeOf<SqlRowValidationError>();
      } else if (unknownErr.code === DUCKKIT_ERROR_CODE.DUPLICATE_COLUMNS) {
        expectTypeOf(unknownErr).toEqualTypeOf<SqlResultError>();
      } else if (unknownErr.code === DUCKKIT_ERROR_CODE.START_FAILED) {
        expectTypeOf(unknownErr).toEqualTypeOf<DuckDBStartError>();
      }
    }
  });

  it('recognizes errors from another copy of the library via Symbol.for()', () => {
    const cases: readonly [string, (value: unknown) => boolean][] = [
      ['ngx-duckkit.sql-query-error', isSqlQueryError],
      ['ngx-duckkit.sql-result-error', isSqlResultError],
      ['ngx-duckkit.sql-row-validation-error', isSqlRowValidationError],
      ['ngx-duckkit.duckdb-start-error', isDuckDBStartError],
    ];
    for (const [key, guard] of cases) {
      class Foreign extends Error {}
      Object.defineProperty(Foreign.prototype, Symbol.for(key), {
        value: true,
      });
      const err = new Foreign('other copy');
      expect(guard(err)).toBe(true);
      expect(guard(new Error('plain'))).toBe(false);
      expect(guard(null)).toBe(false);
    }
  });
});
