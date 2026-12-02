import { useSyncExternalStore } from 'react';

import { getImageTaskSummaries, subscribeImageTasks } from '@/services/image-task-queue';

export function useImageTaskSummaries() {
  return useSyncExternalStore(subscribeImageTasks, getImageTaskSummaries, getImageTaskSummaries);
}

export function useImageTask<T>(queue: { getTask: (key: string) => T | undefined }, key: string) {
  return useSyncExternalStore(subscribeImageTasks, () => queue.getTask(key), () => undefined);
}
