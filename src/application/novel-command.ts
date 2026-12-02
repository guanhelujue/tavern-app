import { registerNovelRequest } from '@/services/novel-coordinator';

type Pending = { novelId: string; promise: Promise<void> };
const pending = new Set<Pending>();
const failures = new Map<string, { novelId: string; retry: () => Promise<void> }>();
let report: (pending: number, error: string) => void = () => {};
let errorMessage = '';

export function configureNovelPersistenceReporter(callback: typeof report) { report = callback; }

/** Track explicit application commits, including synchronous optimistic edit commands. */
export function commitNovelCommand(novelId: string, write: () => Promise<void>, retry = write, release?: () => void, failureKey = novelId) {
  const releaseRequest = release ?? registerNovelRequest(novelId, 'persistence').release;
  const entry: Pending = { novelId, promise: Promise.resolve() };
  let operation: Promise<void>;
  try { operation = write(); } catch (error) { operation = Promise.reject(error); }
  entry.promise = operation;
  pending.add(entry);
  report(pending.size, errorMessage);
  const finish = () => { pending.delete(entry); releaseRequest(); report(pending.size, errorMessage); };
  void operation.then(finish, (error) => {
    if (!failures.has(failureKey)) failures.set(failureKey, { novelId, retry });
    errorMessage = error instanceof Error ? error.message : String(error);
    finish();
  });
  return operation;
}

export async function waitForNovelCommands(novelId?: string) {
  await Promise.allSettled([...pending].filter((entry) => !novelId || entry.novelId === novelId).map((entry) => entry.promise));
}

export async function retryNovelCommands() {
  for (const [key, { novelId, retry }] of failures) {
    await commitNovelCommand(novelId, retry, retry, undefined, key);
    failures.delete(key);
  }
  errorMessage = '';
  report(pending.size, errorMessage);
}

export function forgetNovelCommands(novelId: string) {
  for (const [key, failure] of failures) if (failure.novelId === novelId) failures.delete(key);
  if (!failures.size) errorMessage = '';
  report(pending.size, errorMessage);
}
