import type { NovelInjectionToggles } from '@/types/tavern';

export type { NovelInjectionToggles };

export function normalizeNovelInjectionToggles(
  value?: Partial<NovelInjectionToggles> | null,
): NovelInjectionToggles {
  return {
    systemPrompt: value?.systemPrompt !== false,
    // Writing-style injection retired; keep field for persisted session compat.
    writingStyle: false,
    gameRules: value?.gameRules !== false,
    characterCards: value?.characterCards !== false,
    worldCards: value?.worldCards !== false,
  };
}
