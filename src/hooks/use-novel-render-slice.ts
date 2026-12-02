import { useShallow } from 'zustand/react/shallow';

import { useTavernStore } from '@/store/tavern-store';
import type { Novel } from '@/types/tavern';

export function useNovelFields<K extends keyof Novel>(novelId: string | undefined, keys: readonly K[]): Pick<Novel, K> | undefined {
  return useTavernStore(useShallow((state) => {
    const novel = state.novels.find((item) => item.id === novelId);
    if (!novel) return undefined;
    const selected = {} as Pick<Novel, K>;
    for (const key of keys) selected[key] = novel[key];
    return selected;
  }));
}

/**
 * Selects a novel for screen rendering while excluding high-churn runtime data.
 * The returned object keeps all persisted fields used by existing screens, but
 * jobs and usage counters cannot invalidate the selector on every progress tick.
 */
export function useNovelRenderSlice(novelId: string | undefined): Omit<Novel, 'novelGenerationJobs' | 'continuationStats'> | undefined {
  return useTavernStore(useShallow((state) => {
    const novel = state.novels.find((item) => item.id === novelId);
    if (!novel) return undefined;
    const { novelGenerationJobs: _jobs, continuationStats: _stats, ...renderSlice } = novel;
    return renderSlice;
  }));
}
