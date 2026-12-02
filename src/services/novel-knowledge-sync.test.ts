import { describe, expect, it, vi } from 'vitest';
import { createEmptyStoryAnalysis } from '@/constants/novel-story-state';
import { buildLegacyNovelInput } from '@/features/novel-creation/legacy-novel-adapter';
import { createEmptyCastCharacter } from '@/services/novel-create-ai';
import { syncStoryAnalysisToKnowledgeBase } from './novel-knowledge-sync';
import { invalidateNovelDerivedState } from './novel-derived-invalidation';
import { castFromDossier, dossierFromCast } from '@/utils/novel-dossiers';
import type { Novel } from '@/types/tavern';
vi.mock('react-native', () => ({ Platform: { OS: 'web' } }));
vi.mock('@/db/database', () => ({ getAppDatabase: vi.fn() }));
vi.mock('@/db/repositories/memories', () => ({ markMemoriesStaleByChapter: vi.fn() }));
vi.mock('@/db/repositories/story-facts', () => ({ markStoryFactsStaleByChapter: vi.fn() }));

function novel(): Novel {
  return {
    ...buildLegacyNovelInput({
      blueprint: { id: 'import', title: '导入故事', premise: '', setting: '校园', protagonist: { identity: '', desire: '', obstacle: '' }, stakes: '', opening: '', direction: '', tone: '', constraints: [], longForm: { engine: '', arcs: [], openThreads: [] } },
      promptDefaults: { systemPrompt: '', shortTermMemoryPrompt: '', midTermMemoryPrompt: '', longTermMemoryPrompt: '' },
    }),
    id: 'import', createdAt: '', updatedAt: '', isContinuationProject: true,
    novelStoryAnalysis: {
      ...createEmptyStoryAnalysis(1),
      characters: [{ id: 'analysis-lu', name: '陆昭', role: '配角', profile: '发小', speechStyle: '爱开玩笑', appearance: '校服', personality: '好奇' }],
      characterStates: [{ characterId: 'analysis-lu', currentState: '刚成为幽灵', goal: '返校', motive: '', speakingStyle: '', knows: [], unknown: [], atChapter: 1 }],
      worldFacts: [{ id: 'world-1', subject: '缚灵规则', content: '幽灵不能离开宿主太远。', canon: true, sourceChapter: 1, validFromChapter: 1 }],
    },
  };
}

describe('continuation analysis uses the shared character library', () => {
  it('links existing cards without copying dynamic analysis into base fields', () => {
    const source = novel();
    source.cast = [{ ...createEmptyCastCharacter(), id: 'auto-lu', name: '陆昭', generatedFromReply: true }];
    const result = syncStoryAnalysisToKnowledgeBase(source);
    expect(result.cast[0].speechStyle).toBe('');
    expect(result.characterDossiers[0].castId).toBe(result.cast[0].id);
    expect(result.loreEntries[0].name).toBe('缚灵规则');
    expect(source.cast).toHaveLength(1);
  });

  it('imports world facts without requiring an extracted character', () => {
    const source = novel();
    source.novelStoryAnalysis!.characters = [];
    expect(syncStoryAnalysisToKnowledgeBase(source).loreEntries[0]?.name).toBe('缚灵规则');
  });

  it('re-files a stale story-derived fact after chapter analysis is rebuilt', () => {
    const source = novel();
    const initial = syncStoryAnalysisToKnowledgeBase(source);
    const staleNovel = { ...source, loreEntries: initial.loreEntries };
    const invalidated = invalidateNovelDerivedState(staleNovel, staleNovel.novelStoryAnalysis!, 1).novel;
    expect(invalidated.loreEntries[0].stale).toBe(true);
    const rebuilt = syncStoryAnalysisToKnowledgeBase({
      ...invalidated,
      novelStoryAnalysis: {
        ...invalidated.novelStoryAnalysis!,
        worldFacts: invalidated.novelStoryAnalysis!.worldFacts.map((item) => ({ ...item, stale: false })),
      },
    });
    expect(rebuilt.loreEntries[0].stale).toBe(false);
    expect(rebuilt.report.skippedLore).toBe(0);
    expect(rebuilt.report.refreshedLore).toBe(1);
  });

  it('skips stale facts and does not refresh a same-name fact from another source', () => {
    const source = novel();
    source.novelStoryAnalysis!.worldFacts = [
      { id: 'stale-fact', subject: '同名', content: '过期', canon: false, sourceChapter: 1, validFromChapter: 1, stale: true },
      { id: 'new-fact', subject: '同名', content: '新来源', canon: false, sourceChapter: 2, validFromChapter: 2 },
    ];
    const existing = {
      id: 'existing', type: 'lore' as const, name: '同名', aliases: [], content: '作者资料', enabled: true,
      stale: true, updatedAt: '2026-01-01', provenance: { kind: 'story-analysis' as const, sourceFactId: 'stale-fact', sourceChapter: 1 },
    };
    const result = syncStoryAnalysisToKnowledgeBase({ ...source, loreEntries: [existing] });
    expect(result.loreEntries).toEqual([existing]);
    expect(result.report.refreshedLore).toBe(0);
    expect(result.report.addedLore).toBe(0);
  });

  it('does not refresh a locked fact', () => {
    const source = novel();
    const fact = source.novelStoryAnalysis!.worldFacts[0];
    const existing = {
      id: 'locked', type: 'lore' as const, name: fact.subject, aliases: [], content: '作者确认', enabled: true,
      stale: true, locked: true, updatedAt: '2026-01-01',
      provenance: { kind: 'story-analysis' as const, sourceFactId: fact.id, sourceChapter: fact.sourceChapter },
    };
    const result = syncStoryAnalysisToKnowledgeBase({ ...source, loreEntries: [existing] });
    expect(result.loreEntries).toEqual([existing]);
    expect(result.report.refreshedLore).toBe(0);
  });

  it('does not overwrite author-maintained cards during analysis refresh', () => {
    const source = novel();
    const card = { ...createEmptyCastCharacter(), id: 'author-card', name: '陆昭', appearance: '作者选定的外貌', personality: '作者的人物性格', generatedFromReply: false };
    source.cast = [card];
    const result = syncStoryAnalysisToKnowledgeBase(source);
    expect(result.cast).toEqual([card]);
    expect(result.report.addedCast).toBe(0);
  });

  it('files missing analysis records as candidates without creating cards', () => {
    const source = novel();
    const existing = { ...createEmptyCastCharacter(), id: 'old-card', name: '陆昭', appearance: '已编辑的旧档案', generatedFromReply: true };
    source.cast = [existing];
    source.characterDossiers = [{ ...dossierFromCast(existing), aliases: ['阿昭'], experience: '作者小传', enabled: false }];
    source.novelStoryAnalysis!.characters.push({ id: 'analysis-shen', name: '沈砚', role: '男主', profile: '捉鬼师' });
    const result = syncStoryAnalysisToKnowledgeBase(source, { refreshGenerated: false });
    expect(result.cast[0]).toEqual(existing);
    expect(result.characterDossiers[0]).toEqual(source.characterDossiers[0]);
    expect(result.cast).toHaveLength(1);
    expect(result.report.addedCast).toBe(0);
    expect(result.characterFiling.candidates.map((item) => item.name)).toContain('沈砚');
    const repeated = syncStoryAnalysisToKnowledgeBase({ ...source, ...result }, { refreshGenerated: false });
    expect(repeated.cast).toEqual(result.cast);
    expect(repeated.report.addedCast).toBe(0);
    expect(repeated.loreEntries).toEqual(result.loreEntries);
  });

  it('keeps authored base fields while preserving biography and switches', () => {
    const source = novel();
    const card = { ...createEmptyCastCharacter(), id: 'auto-card', name: '陆昭', appearance: '旧外貌', generatedFromReply: true };
    source.cast = [card];
    source.characterDossiers = [{ ...dossierFromCast(card), experience: '作者小传', aliases: ['阿昭'], enabled: false }];
    const result = syncStoryAnalysisToKnowledgeBase(source);
    expect(castFromDossier(result.characterDossiers[0], undefined, result.cast[0]).appearance).toBe('旧外貌');
    expect(result.characterDossiers[0].experience).toBe('作者小传');
    expect(result.characterDossiers[0].aliases).toEqual(['阿昭']);
    expect(result.characterDossiers[0].enabled).toBe(false);
    expect(source.characterDossiers[0].content).toContain('旧外貌');
  });
});
