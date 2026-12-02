import { describe, expect, it } from 'vitest';

import type { Novel, NovelCharacterState, NovelStoryAnalysis, NovelStoryCharacter } from '@/types/tavern';
import {
  formatCharacterRuntimeStateForPrompt,
  formatStoryCharacterStateForPrompt,
  selectCurrentStoryCharacterEntries,
  selectCurrentStoryCharacters,
  selectCurrentStoryParticipants,
} from './character-prompt-context';

function state(overrides: Partial<NovelCharacterState> = {}): NovelCharacterState {
  return {
    characterId: 'char-1',
    currentState: '左臂受伤，行动受限',
    goal: '在天亮前找到出口',
    motive: '保护同行者',
    speakingStyle: '疼痛时句子更短',
    knows: ['钥匙在守卫身上'],
    unknown: ['同伴已经叛变'],
    atChapter: 12,
    ...overrides,
  };
}

describe('character prompt runtime context', () => {
  it('keeps mutable state and information boundaries explicit', () => {
    const result = formatCharacterRuntimeStateForPrompt(state());

    expect(result).toContain('截至第12章');
    expect(result).toContain('现状：左臂受伤，行动受限');
    expect(result).toContain('当前目标：在天亮前找到出口');
    expect(result).toContain('已知：钥匙在守卫身上');
    expect(result).toContain('未知：同伴已经叛变');
  });

  it('excludes stale state and bounds growing knowledge lists', () => {
    expect(formatCharacterRuntimeStateForPrompt(state({ stale: true }))).toBe('');

    const result = formatCharacterRuntimeStateForPrompt(state({
      knows: Array.from({ length: 10 }, (_, index) => `情报${index + 1}`),
      unknown: [],
    }));
    expect(result).toContain('情报6');
    expect(result).not.toContain('情报7');
  });

  it('uses scene participants and explicit mentions without falling back to static cards', () => {
    const resident: NovelStoryCharacter = { id: 'a', name: '甲', role: '配角', profile: 'STATIC_CARD', stale: false };
    const onDemand: NovelStoryCharacter = { id: 'b', name: '沈掌柜', role: '配角', profile: 'STATIC_OTHER', stale: false };
    const novel = { cast: [
      { id: 'a', name: '甲', contextMode: 'resident', profession: '', age: '', gender: '', height: '', weight: '', appearance: '', personality: '', speechStyle: '', background: '' },
      { id: 'b', name: '沈掌柜', contextMode: 'onDemand', profession: '', age: '', gender: '', height: '', weight: '', appearance: '', personality: '', speechStyle: '', background: '' },
    ] } as unknown as Novel;
    const selected = selectCurrentStoryCharacters(novel, [resident, onDemand], '收到沈掌柜旧约求援', { sceneParticipantIds: [] });
    expect(selected.map((item) => item.id)).toEqual(['a', 'b']);
    expect(selectCurrentStoryParticipants(novel, [resident, onDemand], '收到沈掌柜旧约求援').map((item) => item.id)).toEqual(['b']);
    expect(formatStoryCharacterStateForPrompt(resident, state({ characterId: 'a', inputOverride: '  完整覆盖文本，不要自动字段  ' }))).toBe('完整覆盖文本，不要自动字段');
    expect(formatStoryCharacterStateForPrompt(resident, state({ characterId: 'a' }))).not.toContain('STATIC_CARD');
  });

  it('activates an on-demand character from scene participant ids', () => {
    const character: NovelStoryCharacter = { id: 'b', name: '沈掌柜', role: '配角', profile: 'STATIC_OTHER' };
    const novel = { cast: [{ id: 'cast-b', name: '沈掌柜', contextMode: 'onDemand', profession: '', age: '', gender: '', height: '', weight: '', appearance: '', personality: '', speechStyle: '', background: '' }] } as unknown as Novel;
    const aliased = { ...character, id: 'analysis-b', canonicalId: 'cast-b' };
    expect(selectCurrentStoryCharacters(novel, [aliased], '', { sceneParticipantIds: ['cast-b'] })).toHaveLength(1);
  });

  it('uses a hand-created cast plus saved state even when analysis has no character rows', () => {
    const novel = { cast: [{ id: 'b', name: '沈掌柜', contextMode: 'resident', profession: '旧职业', age: '', gender: '', height: '', weight: '', appearance: '', personality: '', speechStyle: '', background: '' }] } as unknown as Novel;
    const analysis = { characters: [], characterStates: [state({ characterId: 'b', currentState: '正在等候回信' })] } as unknown as NovelStoryAnalysis;
    const entries = selectCurrentStoryCharacterEntries(novel, analysis, '');
    expect(entries).toHaveLength(1);
    expect(formatStoryCharacterStateForPrompt(entries[0]!.character, entries[0]!.state)).toContain('正在等候回信');
    expect(formatStoryCharacterStateForPrompt(entries[0]!.character, entries[0]!.state)).not.toContain('旧职业');
  });

  it('recalls resident cast even when imported legacy data carries the retired disabled flag', () => {
    const novel = {
      cast: [{ id: 'b', name: '沈掌柜', contextMode: 'resident', profession: '', age: '', gender: '', height: '', weight: '', appearance: '', personality: '', speechStyle: '', background: '' }],
      characterDossiers: [{ id: 'd', castId: 'b', name: '沈掌柜', aliases: [], content: '', experience: '', experienceDraft: '', enabled: false, updatedAt: '2026-01-01T00:00:00.000Z' }],
    } as unknown as Novel;
    const analysis = { characters: [], characterStates: [state({ characterId: 'b' })] } as unknown as NovelStoryAnalysis;
    expect(selectCurrentStoryCharacterEntries(novel, analysis, '').map(entry => entry.character.name)).toEqual(['沈掌柜']);
  });
});
