import { describe, expect, it } from 'vitest';
import { createEmptyStoryAnalysis } from '@/constants/novel-story-state';
import type { Novel, NovelCastCharacter, NovelCharacterRuntimeInput } from '@/types/tavern';
import { preserveAuthoredCharacterRuntime, saveCharacterRuntime, sceneStateFromAnalysis } from './character-runtime';
import { stripNovelBodyForPersistence } from '@/store/tavern-store-persistence';

function cast(id: string, name: string): NovelCastCharacter {
  return { id, name, aliases: [], profession: '', age: '', gender: '', height: '', weight: '', appearance: '基础外貌', personality: '基础性格', speechStyle: '', background: '', motive: '' };
}

function novel(overrides: Partial<Novel> = {}): Novel {
  return { id: 'runtime-test', name: '测试', cast: [cast('a', '陆昭'), cast('b', '沈砚')], characterDossiers: [], loreEntries: [], relationGraphs: [], novelStoryAnalysis: createEmptyStoryAnalysis(3), chapters: [], quickTravel: undefined, sceneState: { summary: '旧场景', participantIds: [], updatedAt: '' }, ...overrides } as Novel;
}

const stateInput: NovelCharacterRuntimeInput = { state: { currentState: '负伤', personality: '暂时沉默', knows: ['秘密'] } };

describe('character runtime', () => {
  it('saves personal state without changing the base card', () => {
    const source = novel();
    const result = saveCharacterRuntime(source, 'a', stateInput);
    expect(result.cast[0]).toEqual(source.cast[0]);
    expect(result.novelStoryAnalysis?.characterStates[0]).toMatchObject({ characterId: 'a', currentState: '负伤', personality: '暂时沉默' });
  });

  it('changes only the selected person state when no relationships are supplied', () => {
    const source = novel({ novelStoryAnalysis: { ...createEmptyStoryAnalysis(3), relationships: [{ id: 'r', fromCharacter: 'a', toCharacter: 'b', relation: '同伴', description: '', atChapter: 1 }] } });
    const result = saveCharacterRuntime(source, 'a', stateInput);
    expect(result.novelStoryAnalysis?.relationships).toEqual(source.novelStoryAnalysis?.relationships);
  });

  it('writes a tombstone when an initial relationship is removed', () => {
    const source = novel({ novelStoryAnalysis: { ...createEmptyStoryAnalysis(3), relationships: [{ id: 'r', fromCharacter: 'a', toCharacter: 'b', relation: '同伴', description: '', atChapter: 1 }] } });
    const input: NovelCharacterRuntimeInput = { state: {}, relationships: [] };
    const result = saveCharacterRuntime(source, 'a', input);
    expect(result.novelStoryAnalysis?.relationships[0]).toMatchObject({ fromCharacter: 'a', toCharacter: 'b', deleted: true });
    expect(result.novelStoryAnalysis?.characterStates).toEqual([]);
  });

  it('does not lock or rewrite the personal state when only relationships change', () => {
    const source = novel({ novelStoryAnalysis: { ...createEmptyStoryAnalysis(3), characterStates: [
      { characterId: 'a', currentState: '等待援助', goal: '', motive: '', speakingStyle: '', knows: [], unknown: [], atChapter: 3, locked: false },
    ] } });
    const result = saveCharacterRuntime(source, 'a', { state: {}, relationships: [
      { id: 'r', fromCharacter: 'a', toCharacter: 'b', relation: '盟友', description: '', atChapter: 3 },
    ] });
    expect(result.novelStoryAnalysis?.characterStates).toEqual(source.novelStoryAnalysis?.characterStates);
  });

  it('rejects self-loops and unrelated relationships', () => {
    const self = { id: 'x', fromCharacter: 'a', toCharacter: 'a', relation: '自恋', description: '', atChapter: 1 };
    expect(() => saveCharacterRuntime(novel(), 'a', { state: {}, relationships: [self] })).toThrow('关系不能指向人物自身');
    const unrelated = { id: 'x', fromCharacter: 'b', toCharacter: 'b', relation: '无关', description: '', atChapter: 1 };
    expect(() => saveCharacterRuntime(novel(), 'a', { state: {}, relationships: [unrelated] })).toThrow('只能在个人档案中修改');
  });

  it('uses the book cast and preserves an imported archive when saving character state', () => {
    const source = novel({ cast: [cast('a', '陆昭')] });
    const imported = { ...source, quickTravel: { activeWorldId: 'archived', worlds: [] } };
    const result = saveCharacterRuntime(imported, 'a', { state: { currentState: '重返校园' } });
    expect(result.novelStoryAnalysis?.characterStates[0]).toMatchObject({ characterId: 'a', currentState: '重返校园' });
    expect(result.quickTravel).toEqual(imported.quickTravel);
  });

  it('keeps characterFiling and sceneState through persistence stripping and JSON round-trip', () => {
    const source = novel({ characterFiling: { round: 2, lastRefreshRound: 2, candidates: [], exiled: [], processedTurnIds: ['turn-1'], recentTurns: [{ id: 'turn-1', round: 1, text: '陆昭出现' }] }, sceneState: { summary: '新场景', participantIds: [], updatedAt: '' } });
    const restored = JSON.parse(JSON.stringify(stripNovelBodyForPersistence(source))) as Novel;
    expect(restored.characterFiling).toEqual(source.characterFiling);
    expect(restored.sceneState).toEqual(source.sceneState);
    expect(restored.novelStoryAnalysis).toBeUndefined();
  });

  it('preserves the latest authored state and deleted relationship across background analysis', () => {
    const generated = { ...createEmptyStoryAnalysis(3), stateVersion: 2, characterStates: [{ characterId: 'a', displayName: '陆昭', identity: '', age: '', appearance: '', personality: '', currentState: '新分析', goal: '', motive: '', speakingStyle: '', knows: [], unknown: [], atChapter: 3, locked: false, stale: false, stateVersion: 2 }], relationships: [] };
    const authored = { ...createEmptyStoryAnalysis(3), stateVersion: 4, characterStates: [{ characterId: 'a', displayName: '陆昭', identity: '', age: '', appearance: '', personality: '', currentState: '手动状态', goal: '', motive: '', speakingStyle: '', knows: [], unknown: [], atChapter: 2, locked: true, stale: false, stateVersion: 4 }], relationships: [{ id: 'deleted-r', fromCharacter: 'a', toCharacter: 'b', relation: '旧关系', description: '', atChapter: 2, locked: true, deleted: true, stale: false }] };
    const result = preserveAuthoredCharacterRuntime(generated, authored);
    expect(result.characterStates[0]).toMatchObject({ currentState: '手动状态', locked: true });
    expect(result.relationships[0]).toMatchObject({ id: 'deleted-r', deleted: true });
  });

  it('derives scene state from the latest non-stale chapter state and participant aliases', () => {
    const analysis = { ...createEmptyStoryAnalysis(3), manifest: { ...createEmptyStoryAnalysis(3).manifest, updatedAt: '2026-01-01T00:00:00.000Z' }, chapterSummaries: [
      { chapter: 3, title: '旧章', summary: '旧', events: '沈砚离开', stateChanges: '旧状态', hookActivity: '', mood: '', stale: true },
      { chapter: 2, title: '新章', summary: '新', events: '昭昭归来', stateChanges: '当前状态', hookActivity: '', mood: '', stale: false },
    ] };
    const result = sceneStateFromAnalysis(analysis, [cast('a', '陆昭'), cast('b', '沈砚',)] .map((item, index) => index === 0 ? { ...item, aliases: ['昭昭'] } : item));
    expect(result).toMatchObject({ summary: '当前状态', sourceTurnId: 'analysis:2', participantIds: ['a'] });
  });
});
