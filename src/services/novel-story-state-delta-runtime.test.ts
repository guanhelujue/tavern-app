import { describe, expect, it } from 'vitest';

import type { NovelCharacterState, NovelStoryAnalysis } from '@/types/tavern';
import { dedupeCharactersInAnalysis, mergeDelta, type StoryAnalysisDelta } from './novel-story-state-delta';

const analysis = (patch: Partial<NovelStoryAnalysis> = {}): NovelStoryAnalysis => ({
  stateVersion: 1,
  lastAnalyzedChapter: 2,
  manifest: { schemaVersion: 1, status: 'complete', progress: 1, totalChapters: 2, updatedAt: '' },
  worldFacts: [], characters: [
    { id: 'analysis-1', canonicalId: 'cast-1', name: '甲', role: '', profile: '', aliases: ['阿甲'] },
    { id: 'analysis-2', canonicalId: 'cast-2', name: '乙', role: '', profile: '' },
  ],
  characterStates: [], relationships: [], timeline: [], plotThreads: [], hooks: [], chapterSummaries: [],
  styleProfile: { pointOfView: '', sentenceLength: '', dialogueRatio: '', pacing: '', languageFeatures: '' },
  ...patch,
});

const delta = (patch: Partial<StoryAnalysisDelta> = {}): StoryAnalysisDelta => ({
  summaries: [], worldFacts: [], characters: [], characterStates: [], relationships: [], timeline: [], plotThreads: [], hooks: [],
  styleProfile: { pointOfView: '', sentenceLength: '', dialogueRatio: '', pacing: '', languageFeatures: '' }, ...patch,
});

const state = (patch: Partial<NovelCharacterState> = {}): NovelCharacterState => ({
  characterId: 'cast-1', currentState: '', goal: '', motive: '', speakingStyle: '', knows: [], unknown: [], atChapter: 1, ...patch,
});

describe('story state delta runtime merge', () => {
  it('binds cast ids to drifting analysis ids and preserves locked manual state', () => {
    const manual = state({ characterId: 'cast-1', displayName: '甲', identity: '卧底', locked: true, currentState: '手动状态' });
    const result = mergeDelta(analysis({ characterStates: [manual] }), delta({
      characters: [{ id: 'drift-1', name: '甲', role: '', profile: '' }],
      characterStates: [state({ characterId: 'drift-1', displayName: '甲', currentState: 'AI 覆盖', atChapter: 2 })],
    }), 2, '');
    expect(result.characterStates).toHaveLength(1);
    expect(result.characterStates[0]).toMatchObject({ characterId: 'cast-1', identity: '卧底', currentState: '手动状态', locked: true });
  });

  it('uses a manual cast id plus display name as an alias when analysis has no canonicalId', () => {
    const base = analysis({
      characters: [{ id: 'analysis-only', name: '甲', role: '', profile: '' }],
      characterStates: [state({ characterId: 'cast-1', displayName: '甲', identity: '卧底', locked: true })],
    });
    const result = mergeDelta(base, delta({ characterStates: [state({ characterId: 'new-analysis-id', displayName: '甲', currentState: 'AI' })] }), 2, '');
    expect(result.characterStates).toEqual([expect.objectContaining({ characterId: 'cast-1', identity: '卧底', locked: true })]);
  });

  it('does not resurrect a locked deleted relationship under a new name or id', () => {
    const result = mergeDelta(analysis({ relationships: [{ id: 'tomb', fromCharacter: 'cast-1', toCharacter: 'cast-2', relation: '宿敌', description: '', atChapter: 2, locked: true, deleted: true }] }), delta({
      relationships: [{ id: 'new', fromCharacter: '甲', toCharacter: '乙', relation: '朋友', description: '', atChapter: 3 }],
    }), 3, '');
    expect(result.relationships).toEqual([expect.objectContaining({ id: 'tomb', deleted: true })]);
  });

  it('updates unlocked state while retaining authored optional identity fields', () => {
    const result = mergeDelta(analysis({ characterStates: [state({ identity: '官员', appearance: '旧伤', currentState: '在城中' })] }), delta({
      characterStates: [state({ currentState: '', goal: '', knows: [], unknown: [], atChapter: 2 })],
    }), 2, '');
    expect(result.characterStates[0]).toMatchObject({ currentState: '', goal: '', knows: [], unknown: [], identity: '官员', appearance: '旧伤' });
  });

  it('deduplicates states by canonical identity and lets locked state win', () => {
    const result = dedupeCharactersInAnalysis(analysis({
      characters: [
        { id: 'a', canonicalId: 'cast-1', name: '甲', role: '', profile: '' },
        { id: 'b', name: '甲', role: '', profile: '' },
      ],
      characterStates: [state({ characterId: 'a', currentState: 'AI', atChapter: 3 }), state({ characterId: 'b', displayName: '甲', currentState: '手动', locked: true, atChapter: 1 })],
    }));
    expect(result.characters).toHaveLength(1);
    expect(result.characterStates).toHaveLength(1);
    expect(result.characterStates[0]).toMatchObject({ currentState: '手动', locked: true });
  });
});
