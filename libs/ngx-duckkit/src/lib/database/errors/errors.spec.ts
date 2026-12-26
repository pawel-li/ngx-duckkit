import { sql, toSqlQuery } from '../../core/sql/sql';
import { SqlQueryError, reasonOf } from './errors';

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
