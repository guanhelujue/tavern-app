type TaskStatus = 'running' | 'ready' | 'failed';
type ImageTask<T> = {
  status: TaskStatus;
  progress: string;
  result?: T;
  error?: string;
};

type TaskSummary = { key: string; label: string; status: TaskStatus; progress: string; error?: string; discard: () => void };
const listeners = new Set<() => void>();
let summaries: TaskSummary[] = [];
let nextQueueId = 0;

export function subscribeImageTasks(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function getImageTaskSummaries() {
  return summaries;
}

/** Jobs belong to a document or character, independently of the screen that launched them. */
export function createImageTaskQueue<T>() {
  const queueId = ++nextQueueId;
  const jobs = new Map<string, { controller: AbortController; label: string; task: ImageTask<T>; paused: boolean; onDiscard?: () => void | Promise<void> }>();
  function publish(key: string) {
    const job = jobs.get(key);
    const summaryKey = `${queueId}/${key}`;
    if (job) {
      const summary = {
        key: summaryKey, label: job.label, status: job.task.status, progress: job.task.progress, error: job.task.error,
        discard: () => { if (jobs.get(key) === job) void discard(key).catch(() => undefined); },
      };
      summaries = summaries.some((entry) => entry.key === summaryKey)
        ? summaries.map((entry) => entry.key === summaryKey ? summary : entry)
        : [...summaries, summary];
    } else {
      summaries = summaries.filter((entry) => entry.key !== summaryKey);
    }
    for (const listener of listeners) listener();
  }
  async function discard(key: string, options?: { preserveCheckpoint?: boolean }) {
    const job = jobs.get(key);
    if (!job) return;
    job.controller.abort();
    try {
      if (!options?.preserveCheckpoint && job.onDiscard) await job.onDiscard();
      if (jobs.get(key) === job) {
        jobs.delete(key);
        publish(key);
      }
    } catch (cause) {
      job.task = { status: 'failed', progress: '', error: `清理候选失败：${cause instanceof Error ? cause.message : String(cause)}` };
      job.paused = true;
      publish(key);
      throw cause;
    }
  }
  function pause(key: string) {
    const job = jobs.get(key);
    if (!job) return false;
    job.paused = true;
    job.controller.abort();
    job.task = { status: 'failed', progress: '', error: '任务已暂停，检查点已保留，可继续生成。' };
    publish(key);
    return true;
  }
  function start(key: string, label: string, run: (signal: AbortSignal, progress: (message: string) => void) => Promise<T>, onDiscard?: () => void | Promise<void>) {
    if (jobs.has(key)) throw new Error('此处已有生图任务，请先处理当前任务。');
    const controller = new AbortController();
    const job = { controller, label, onDiscard, paused: false, task: { status: 'running', progress: '已提交' } as ImageTask<T> };
    jobs.set(key, job);
    publish(key);
    const update = (task: ImageTask<T>) => {
      if (jobs.get(key) !== job || controller.signal.aborted) return;
      job.task = task;
      publish(key);
    };
    void Promise.resolve().then(() => {
      if (controller.signal.aborted) throw new Error('任务已取消');
      return run(controller.signal, (progress) => update({ status: 'running', progress }));
    }).then(
      (result) => { if (!job.paused) update({ status: 'ready', progress: '', result }); },
      (cause: unknown) => { if (!job.paused) update({ status: 'failed', progress: '', error: cause instanceof Error ? cause.message : String(cause) }); },
    );
  }
  const getTask = (key: string) => jobs.get(key)?.task;
  async function discardWhere(predicate: (key: string) => boolean) {
    await Promise.all([...jobs.keys()].filter(predicate).map((key) => discard(key)));
  }
  return { start, pause, discard, discardWhere, getTask };
}
