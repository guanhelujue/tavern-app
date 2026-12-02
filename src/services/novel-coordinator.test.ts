import { describe, expect, it } from 'vitest';
import { acquireNovelMutation, drainAndDeleteNovel, registerNovelRequest, reopenNovelOperations, reuseNovelRequest } from './novel-coordinator';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

describe('novel operation coordination', () => {
  it('shares a pending request without repeating the task', async () => {
    const wait = deferred<number>();
    let calls = 0;
    const task = () => { calls++; return wait.promise; };
    const first = reuseNovelRequest('dedupe', 'filing', task);
    const second = reuseNovelRequest('dedupe', 'filing', task);
    expect(second).toBe(first);
    wait.resolve(42);
    expect(await first).toBe(42);
    expect(calls).toBe(1);
  });

  it('cancels first, waits for actual settlement and prevents new operations during deletion', async () => {
    const release = acquireNovelMutation('delete')!;
    const request = registerNovelRequest('delete', 'write');
    let deleted = false;
    const removal = drainAndDeleteNovel('delete', async () => { deleted = true; });
    expect(request.signal.aborted).toBe(true);
    expect(acquireNovelMutation('delete')).toBeNull();
    expect(() => registerNovelRequest('delete', 'late')).toThrow('正在删除');
    release();
    await Promise.resolve();
    expect(deleted).toBe(false);
    request.release();
    await removal;
    expect(deleted).toBe(true);
    expect(() => registerNovelRequest('delete', 'late-biography-save')).toThrow();
    reopenNovelOperations('delete');
    const imported = registerNovelRequest('delete', 'explicit-import');
    imported.release();
  });

  it('allows independent novels and recovers admission after a failed deletion', async () => {
    const releaseA = acquireNovelMutation('a')!;
    const releaseB = acquireNovelMutation('b')!;
    expect(acquireNovelMutation('a')).toBeNull();
    releaseA(); releaseB();
    await expect(drainAndDeleteNovel('a', async () => { throw new Error('disk full'); })).rejects.toThrow('disk full');
    const retry = acquireNovelMutation('a');
    expect(retry).not.toBeNull();
    retry?.();
  });
});
