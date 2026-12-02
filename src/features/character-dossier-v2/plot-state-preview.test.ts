import { describe, expect, it } from 'vitest';

import type { NovelCastCharacter, NovelStoryAnalysis } from '@/types/tavern';
import { buildPlotStatePreview, createCharacterPlotState } from './plot-state-preview';

const character = (patch: Partial<NovelCastCharacter> = {}) => ({
  id: 'c1', name: '甲', profession: '', age: '', gender: '', height: '', weight: '', appearance: '', personality: '基础性格', speechStyle: '', background: '', ...patch,
} as NovelCastCharacter);

const analysis = (patch: Partial<NovelStoryAnalysis> = {}) => ({
  stateVersion: 1, lastAnalyzedChapter: 3, manifest: { schemaVersion: 1, status: 'complete', progress: 1, totalChapters: 3, updatedAt: '' },
  worldFacts: [], characters: [{ id: 'c1', name: '甲', role: '', profile: '', appearance: '当前外观', personality: '当前性格', speechStyle: '当前语气' }], characterStates: [{ characterId: 'c1', currentState: '受伤', goal: '逃离', motive: '求生', speakingStyle: '低声', knows: ['秘密'], unknown: ['真相'], atChapter: 3 }], relationships: [], timeline: [], plotThreads: [], hooks: [], chapterSummaries: [], styleProfile: { pointOfView: '', sentenceLength: '', dialogueRatio: '', pacing: '', languageFeatures: '' }, ...patch,
} as NovelStoryAnalysis);

describe('plot state preview', () => {
  it('merges current personality into one personality field', () => {
    expect(createCharacterPlotState(character(), analysis()).personality).toBe('当前性格');
  });

  it('does not fall back to basic personality without story analysis', () => {
    expect(createCharacterPlotState(character()).personality).toBe('');
  });

  it('round trips knowledge lines into state arrays at input time', () => {
    const draft = createCharacterPlotState(character(), analysis());
    expect(draft.knows.split('\n')).toEqual(['秘密']);
    expect(draft.unknown.split('\n')).toEqual(['真相']);
  });

  it('uses override as the whole character input without automatic fields or duplicate name', () => {
    const draft = { ...createCharacterPlotState(character(), analysis()), inputOverride: '只保留这段' };
    const preview = buildPlotStatePreview([{ id: 'c1', plot: draft }], ['c1'], '');
    expect(preview).toContain('只保留这段');
    expect(preview).not.toContain('当前性格');
    expect(preview).not.toContain('甲');
  });

  it('does not create runtime values when the world has no analysis', () => {
    const draft = createCharacterPlotState(character(), undefined);
    expect(draft.personality).toBe('');
    expect(draft.appearance).toBe('');
    expect(draft.situation).toBe('');
  });
});
