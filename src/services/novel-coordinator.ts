/** Business occupancy, request cancellation and in-flight reuse have distinct lifetimes. */
type Request = { kind: string; controller: AbortController };
type Activity = { mutation?: symbol; requests: Map<symbol, Request>; closing: boolean; waiters: Set<() => void> };

const activities = new Map<string, Activity>();
const sharedTasks = new Map<string, Promise<unknown>>();
const deletedNovels = new Set<string>();

/** Only an explicit import/create may admit a previously deleted identity again. */
export function reopenNovelOperations(novelId: string) { deletedNovels.delete(novelId); }

function activity(novelId: string): Activity {
  let value = activities.get(novelId);
  if (!value) {
    value = { requests: new Map(), closing: false, waiters: new Set() };
    activities.set(novelId, value);
  }
  return value;
}

function changed(value: Activity) {
  for (const wake of value.waiters) wake();
  value.waiters.clear();
}

function aborted() {
  const error = new Error('作品正在删除，操作已取消。');
  error.name = 'AbortError';
  return error;
}

export function acquireNovelMutation(novelId: string): (() => void) | null {
  const value = activity(novelId);
  if (deletedNovels.has(novelId) || value.closing || value.mutation) return null;
  const token = Symbol(novelId);
  value.mutation = token;
  return () => {
    if (value.mutation !== token) return;
    value.mutation = undefined;
    changed(value);
  };
}

export function hasNovelMutation(novelId: string) {
  return Boolean(activities.get(novelId)?.mutation);
}

/** Reserve a mutating task and register its cancellable network lifetime together. */
export function acquireNovelTask(novelId: string, kind: string) {
  const releaseMutation = acquireNovelMutation(novelId);
  if (!releaseMutation) return null;
  const request = registerNovelRequest(novelId, kind);
  return {
    signal: request.signal,
    release: () => { request.release(); releaseMutation(); },
  };
}

export function registerNovelRequest(novelId: string, kind: string, externalSignal?: AbortSignal) {
  const value = activity(novelId);
  if (deletedNovels.has(novelId) || value.closing) throw aborted();
  const token = Symbol(kind);
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (externalSignal?.aborted) abort();
  else externalSignal?.addEventListener('abort', abort, { once: true });
  value.requests.set(token, { kind, controller });
  return {
    signal: controller.signal,
    isCurrent: () => value.requests.has(token) && !controller.signal.aborted && !value.closing,
    release: () => {
      externalSignal?.removeEventListener('abort', abort);
      value.requests.delete(token);
      changed(value);
    },
  };
}

export function abortNovelOperations(novelId: string, kind?: string) {
  const value = activities.get(novelId);
  for (const request of value?.requests.values() ?? []) {
    if (!kind || request.kind === kind) request.controller.abort();
  }
}

export async function runNovelRequest<T>(
  novelId: string,
  kind: string,
  task: (signal: AbortSignal) => Promise<T>,
  externalSignal?: AbortSignal,
): Promise<T> {
  const request = registerNovelRequest(novelId, kind, externalSignal);
  try {
    if (request.signal.aborted) throw aborted();
    const result = await task(request.signal);
    if (!request.isCurrent()) throw aborted();
    return result;
  } finally { request.release(); }
}

export function reuseNovelRequest<T>(novelId: string, kind: string, task: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const key = JSON.stringify([novelId, kind]);
  const existing = sharedTasks.get(key) as Promise<T> | undefined;
  if (existing) return existing;
  const pending = runNovelRequest(novelId, kind, task);
  sharedTasks.set(key, pending);
  const clear = () => { if (sharedTasks.get(key) === pending) sharedTasks.delete(key); };
  void pending.then(clear, clear);
  return pending;
}

/** Close admission before cancellation; an ignored abort cannot publish after deletion. */
export async function drainAndDeleteNovel<T>(novelId: string, remove: () => Promise<T>): Promise<T> {
  const value = activity(novelId);
  if (value.closing) throw new Error('作品正在删除。');
  value.closing = true;
  abortNovelOperations(novelId);
  try {
    while (value.mutation || value.requests.size) {
      await new Promise<void>((resolve) => value.waiters.add(resolve));
    }
    const result = await remove();
    deletedNovels.add(novelId);
    return result;
  } finally {
    value.closing = false;
    changed(value);
    if (!value.mutation && !value.requests.size) activities.delete(novelId);
  }
}
