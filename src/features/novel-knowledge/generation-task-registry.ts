import { useSyncExternalStore } from 'react';
import type { NovelLoreEntry } from '@/types/tavern';
import { generateId } from '@/utils/helpers';

export type GenerationTaskStatus = 'running' | 'ready' | 'failed';
type TaskInput = { novelId: string; label: string } & (
  | { kind: 'expansion'; collectionId: string; existingTargets?: NovelLoreEntry[]; onApplied: (entries: NovelLoreEntry[]) => void }
  | { kind: 'world'; mode: 'world' | 'organize'; onApplied: () => void }
);
export type GenerationTask = TaskInput & { id: string; status: GenerationTaskStatus; progress: string };

const initial = { tasks: [] as GenerationTask[], visibleId: null as string | null };
let snapshot = initial;
const listeners = new Set<() => void>();

function publish(next: typeof snapshot) {
  snapshot = next;
  listeners.forEach(listener => listener());
}

export function openGenerationTask(input: TaskInput) {
  const task: GenerationTask = { ...input, id: generateId('generation'), status: 'ready', progress: '填写要求' };
  publish({ tasks: [...snapshot.tasks, task], visibleId: task.id });
  return task.id;
}

export function showGenerationTask(id: string) {
  if (snapshot.visibleId !== id && snapshot.tasks.some(task => task.id === id)) publish({ ...snapshot, visibleId: id });
}

export function backgroundGenerationTask(id: string) {
  if (snapshot.visibleId === id) publish({ ...snapshot, visibleId: null });
}

export function closeGenerationTask(id: string) {
  const tasks = snapshot.tasks.filter(task => task.id !== id);
  if (tasks.length !== snapshot.tasks.length) publish({ tasks, visibleId: snapshot.visibleId === id ? null : snapshot.visibleId });
}

/** Remove every background generation belonging to a deleted novel. */
export function closeGenerationTasksForNovel(novelId: string) {
  const tasks = snapshot.tasks.filter(task => task.novelId !== novelId);
  if (tasks.length !== snapshot.tasks.length) {
    const visibleId = snapshot.visibleId && tasks.some(task => task.id === snapshot.visibleId) ? snapshot.visibleId : null;
    publish({ tasks, visibleId });
  }
}

export function updateGenerationTask(id: string, status: GenerationTaskStatus, progress: string) {
  const task = snapshot.tasks.find(item => item.id === id);
  if (!task || (task.status === status && task.progress === progress)) return;
  publish({ ...snapshot, tasks: snapshot.tasks.map(item => item.id === id ? { ...item, status, progress } : item) });
}

export const getGenerationTasks = () => snapshot;
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
export function useGenerationTasks() {
  return useSyncExternalStore(subscribe, getGenerationTasks, () => initial);
}
