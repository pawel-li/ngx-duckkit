import { MAX_DELAY } from './constants';
import { TaskQueue, TimeLimit, abortable, untilAborted } from './tasks';

describe('abortable', () => {
  it('settles like the promise while no signal aborts', async () => {
    const { signal } = new AbortController();

    await expect(
      abortable(Promise.resolve(1), [undefined, signal]),
    ).resolves.toBe(1);
    await expect(
      abortable(Promise.reject(new Error('no')), [signal]),
    ).rejects.toThrow('no');
  });

  it('rejects with the reason of whichever signal aborts, before or after the call', async () => {
    const never = new Promise(() => undefined);
    const first = new AbortController();
    const second = new AbortController();

    const pending = abortable(never, [first.signal, second.signal]);
    second.abort(new Error('second'));
    await expect(pending).rejects.toThrow('second');
    await expect(
      abortable(never, [first.signal, second.signal]),
    ).rejects.toThrow('second');
  });

  it('removes listeners from sibling signals immediately on abort or pre-abort', async () => {
    const never = new Promise(() => undefined);
    const first = new AbortController();
    const second = new AbortController();
    const addFirst = vi.spyOn(first.signal, 'addEventListener');
    const addSecond = vi.spyOn(second.signal, 'addEventListener');

    const pending = abortable(never, [first.signal, second.signal]);
    second.abort(new Error('stop'));
    await expect(pending).rejects.toThrow('stop');
    expect(addFirst).toHaveBeenCalledTimes(1);
    expect(addSecond).toHaveBeenCalledTimes(1);
    const listenSignal = addFirst.mock.calls[0][2] as AddEventListenerOptions;
    expect(listenSignal.signal?.aborted).toBe(true);

    const third = new AbortController();
    const fourth = new AbortController();
    const addFourth = vi.spyOn(fourth.signal, 'addEventListener');
    third.abort(new Error('already'));
    await expect(
      abortable(never, [third.signal, fourth.signal]),
    ).rejects.toThrow('already');
    expect(addFourth).not.toHaveBeenCalled();
  });
});

describe('untilAborted', () => {
  it('resolves once the signal aborts, before or after the call', async () => {
    const stop = new AbortController();
    const done = vi.fn();
    const waiting = untilAborted(stop.signal).then(done);
    await Promise.resolve();
    expect(done).not.toHaveBeenCalled();

    stop.abort(new Error('stop'));
    await waiting;
    expect(done).toHaveBeenCalledOnce();
    const addListener = vi.spyOn(stop.signal, 'addEventListener');
    await expect(untilAborted(stop.signal)).resolves.toBeUndefined();
    expect(addListener).not.toHaveBeenCalled();
  });
});

describe('TaskQueue', () => {
  it('starts each task only once the one before has settled, failed or not', async () => {
    const queue = new TaskQueue();
    const log: string[] = [];
    const task =
      (name: string, fail = false) =>
      async () => {
        log.push(`start ${name}`);
        await Promise.resolve();
        log.push(`end ${name}`);
        if (fail) throw new Error(name);
        return name;
      };

    const a = queue.run(task('a', true), []);
    const b = queue.run(task('b'), []);

    await expect(a).rejects.toThrow('a');
    await expect(b).resolves.toBe('b');
    expect(log).toEqual(['start a', 'end a', 'start b', 'end b']);
  });
});

describe('TimeLimit', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());
  const reason = new Error('late');

  it('counts from begin(), and anew when that comes again', () => {
    const limit = new TimeLimit(100, () => reason);
    vi.advanceTimersByTime(1000);
    limit.begin();
    vi.advanceTimersByTime(99);
    limit.begin();
    vi.advanceTimersByTime(99);
    expect(limit.signal.aborted).toBe(false);
    vi.advanceTimersByTime(1);
    expect(limit.signal.reason).toBe(reason);
  });

  it('counts no more after end()', () => {
    const limit = new TimeLimit(100, () => reason);
    limit.begin();
    limit.end();
    vi.advanceTimersByTime(1000);
    expect(limit.signal.aborted).toBe(false);
  });

  it.each([Infinity, MAX_DELAY + 1])('does not take %s for no time', (ms) => {
    const limit = new TimeLimit(ms, () => reason);
    limit.begin();
    vi.advanceTimersByTime(1000);
    expect(limit.signal.aborted).toBe(false);
  });
});
