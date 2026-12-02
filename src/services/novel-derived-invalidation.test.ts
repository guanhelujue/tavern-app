import { describe, expect, it, vi } from 'vitest';
import { createEmptyStoryAnalysis } from '@/constants/novel-story-state';
import type { Novel } from '@/types/tavern';
import { invalidateNovelDerivedState } from './novel-derived-invalidation';
vi.mock('react-native', () => ({ Platform: { OS: 'web' } }));
vi.mock('@/db/database', () => ({ getAppDatabase: vi.fn() }));
vi.mock('@/db/repositories/memories', () => ({ markMemoriesStaleByChapter: vi.fn() }));
vi.mock('@/db/repositories/story-facts', () => ({ markStoryFactsStaleByChapter: vi.fn() }));

function novel(overrides: Partial<Novel> = {}): Novel {
  return {
    id: 'novel',
    name: '测试',
    loreEntries: [],
    characterDossiers: [],
    cast: [],
    novelStoryAnalysis: createEmptyStoryAnalysis(1),
    ...overrides,
  } as Novel;
}

describe('invalidateNovelDerivedState', () => {
  it('keeps author lore fresh while invalidating story-derived lore', () => {
    const author = {
      id: 'author', type: 'lore' as const, name: '作者设定', aliases: [], content: '固定事实',
      enabled: true, locked: false, provenance: 'author', updatedAt: '2026-01-01',
    };
    const locked = { ...author, id: 'locked', name: '锁定设定', provenance: undefined, locked: true };
    const derived = {
      ...author, id: 'derived', name: '剧情事实', provenance: { kind: 'story-analysis', sourceFactId: 'fact-1', sourceChapter: 2 }, sourceEventIds: ['event-1'],
    };
    const legacy = { ...author, id: 'legacy', provenance: undefined };
    const earlier = { ...derived, id: 'early', provenance: { ...derived.provenance, sourceChapter: 1 } };
    const result = invalidateNovelDerivedState(novel({ loreEntries: [author, locked, legacy, earlier, derived] }), null, 2);
    expect(result.novel.loreEntries).toEqual([
      author,
      locked,
      legacy,
      earlier,
      { ...derived, stale: true, stateVersion: result.stateVersion },
    ]);
  });

  it('invalidates only derived state at or after the edited chapter', () => {
    const source = novel({
      loreEntries: [{
        id: 'lore', type: 'lore', name: '第三章事实', aliases: [], content: '事实', enabled: true,
        sourceEventIds: ['event'], provenance: { kind: 'story-analysis', sourceFactId: 'new', sourceChapter: 3 }, updatedAt: '2026-01-01',
      }],
      novelStoryAnalysis: {
        ...createEmptyStoryAnalysis(3),
        worldFacts: [
          { id: 'old', subject: '旧', content: '旧事实', canon: false, sourceChapter: 1, validFromChapter: 1 },
          { id: 'new', subject: '新', content: '新事实', canon: false, sourceChapter: 3, validFromChapter: 3 },
          { id: 'locked', subject: '定', content: '已锁定', canon: true, sourceChapter: 3, validFromChapter: 3, locked: true },
        ],
      },
    });
    const result = invalidateNovelDerivedState(source, source.novelStoryAnalysis!, 3);
    expect(result.novel.loreEntries[0].stale).toBe(true);
    expect(result.analysis?.worldFacts.map((item) => item.stale)).toEqual([undefined, true, undefined]);
  });
});
