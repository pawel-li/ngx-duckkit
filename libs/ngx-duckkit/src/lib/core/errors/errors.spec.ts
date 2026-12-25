import { DUCKKIT_ERROR_CODE } from './constants';
import { DuckkitError, isDuckkitError, isTabClosed, messageOf } from './errors';
import { DuckkitErrorCode } from './types';

describe('DUCKKIT_ERROR_CODE', () => {
  it('names each code after its value, a plain string that error.code compares to', () => {
    for (const [name, code] of Object.entries(DUCKKIT_ERROR_CODE))
      expect(code).toBe(name.toLowerCase().replaceAll('_', '-'));

    const error: DuckkitError = new DuckkitError(
      DUCKKIT_ERROR_CODE.DESTROYED,
      'gone',
    );
    expect(error.code).toBe('destroyed');
    // Each code stays its own string type, as `as const` keeps it, so a misspelt one fails.
    expectTypeOf<DuckkitErrorCode>().toEqualTypeOf<
      | 'not-in-browser'
      | 'bad-bundle'
      | 'start-failed'
      | 'storage-unsupported'
      | 'storage-in-use'
      | 'worker-failed'
      | 'tab-closed'
      | 'query-timeout'
      | 'unknown-table'
      | 'refresh-failed'
      | 'query-failed'
      | 'duplicate-columns'
      | 'unsupported-type'
      | 'too-many-columns'
      | 'row-invalid'
      | 'row-changed'
      | 'no-provider'
      | 'destroyed'
    >();
  });
});

describe('DuckkitError', () => {
  it('is an Error with a code, a message and a cause', () => {
    const cause = new Error('inner');
    const error = new DuckkitError('destroyed', 'gone', { cause });

    expect(error).toBeInstanceOf(Error);
    expect(error).toMatchObject({
      name: 'DuckkitError',
      code: 'destroyed',
      message: 'gone',
      cause,
    });
    expect(String(error)).toBe('DuckkitError: gone');
  });

  it('keeps its mark on the prototype, out of logs and comparisons', () => {
    expect(
      Object.getOwnPropertySymbols(new DuckkitError('destroyed', 'gone')),
    ).toEqual([]);
  });
});

describe('isDuckkitError', () => {
  it('knows the errors of this library, subclasses included', () => {
    class Subclass extends DuckkitError<'destroyed'> {}

    expect(isDuckkitError(new DuckkitError('no-provider', 'x'))).toBe(true);
    expect(isDuckkitError(new Subclass('destroyed', 'x'))).toBe(true);
  });

  it('knows errors from another copy of the library, where instanceof fails', () => {
    // Another copy has its own classes, marked with the same Symbol.for() symbol.
    class OtherCopy extends Error {}
    Object.defineProperty(
      OtherCopy.prototype,
      Symbol.for('ngx-duckkit.error'),
      { value: true },
    );
    const error = new OtherCopy('x');

    expect(error).not.toBeInstanceOf(DuckkitError);
    expect(isDuckkitError(error)).toBe(true);
  });

  it('is false for anything else, aborts included', () => {
    for (const value of [
      new Error('x'),
      new DOMException('Superseded', 'AbortError'),
      'x',
      null,
      undefined,
      {},
    ])
      expect(isDuckkitError(value)).toBe(false);
  });
});

describe('isTabClosed', () => {
  const closed = new DuckkitError('tab-closed', 'closed');

  it('finds the reason in an error that came of it', () => {
    const start = new DuckkitError('start-failed', '', { cause: closed });
    const refresh = new DuckkitError('refresh-failed', '', { cause: start });
    for (const error of [closed, start, refresh])
      expect(isTabClosed(error)).toBe(true);
  });

  it('is false for all else', () => {
    const failed = new DuckkitError('worker-failed', 'failed', {
      cause: new Error('out of memory'),
    });
    for (const value of [failed, new Error('x'), 'x', undefined, null])
      expect(isTabClosed(value)).toBe(false);
  });
});

describe('messageOf', () => {
  it('reads the message of anything that has one, and turns the rest into text', () => {
    expect(messageOf(new Error('broken'))).toBe('broken');
    // As Angular's HttpErrorResponse, which is not an Error.
    expect(messageOf({ message: '404 Not Found' })).toBe('404 Not Found');
    expect(messageOf('broken')).toBe('broken');
    expect(messageOf(null)).toBe('null');
    expect(messageOf(undefined)).toBe('undefined');
  });
});
