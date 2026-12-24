import { TaskQueue, abortable, untilAborted } from './tasks';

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
    await expect(untilAborted(stop.signal)).resolves.toBeUndefined();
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
