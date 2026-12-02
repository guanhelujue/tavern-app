export function isAbortError(error: unknown): boolean {
  return error instanceof Error && (error.name === 'AbortError' || /aborted|abort|取消/i.test(error.message));
}

/** React Native's AbortSignal does not expose the browser throwIfAborted API. */
export function throwIfAborted(signal?: AbortSignal) {
  if (signal?.aborted) throw Object.assign(new Error('请求已取消。'), { name: 'AbortError' });
}

export function sleepAbortable(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(Object.assign(new Error('请求已取消。'), { name: 'AbortError' }));
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', abort);
      resolve();
    }, ms);
    const abort = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      reject(Object.assign(new Error('请求已取消。'), { name: 'AbortError' }));
    };
    signal?.addEventListener('abort', abort, { once: true });
  });
}

export async function withAbortableRetries<T>({ retryCount, signal, run, shouldRetry }: {
  retryCount: number;
  signal?: AbortSignal;
  run: (attempt: number) => Promise<T>;
  shouldRetry: (error: unknown) => boolean;
}): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt <= retryCount; attempt += 1) {
    if (signal?.aborted) throw Object.assign(new Error('请求已取消。'), { name: 'AbortError' });
    try { return await run(attempt); } catch (error) {
      lastError = error;
      if (attempt >= retryCount || isAbortError(error) || !shouldRetry(error)) throw error;
      await sleepAbortable(400 * (attempt + 1), signal);
    }
  }
  throw lastError instanceof Error ? lastError : new Error('请求失败。');
}
