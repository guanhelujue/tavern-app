import { describe, expect, it } from 'vitest';

import type { NovelCastCharacter, NovelCharacterRelationship, NovelStoryCharacter } from '@/types/tavern';

import { resolveEffectiveCharacterRelationships } from './character-relationship-context';

function cast(id: string, name: string, targetId?: string): NovelCastCharacter {
  return {
    id,
    name,
    profession: '',
    age: '',
    gender: '',
    height: '',
    weight: '',
    appearance: '',
    personality: '',
    speechStyle: '',
    background: '',
    relations: targetId ? [{ id: 'r-1', targetName: '乙', targetCastId: targetId, label: '旧友' }] : undefined,
  };
}

describe('effective character relationships', () => {
  it('lets current story state replace the same directed card relation', () => {
    const characters = [cast('a', '甲', 'b'), cast('b', '乙')];
    const dynamic: NovelCharacterRelationship[] = [{
      id: 'live-1',
      fromCharacter: '甲',
      toCharacter: '乙',
      relation: '决裂',
      description: '不再互相信任',
      atChapter: 12,
    }];

    const resolved = resolveEffectiveCharacterRelationships(characters, dynamic);

    expect(resolved).toHaveLength(1);
    expect(resolved[0]?.relation).toBe('决裂');
  });

  it('keeps card relations when no newer state exists', () => {
    const resolved = resolveEffectiveCharacterRelationships([cast('a', '甲', 'b'), cast('b', '乙')]);
    expect(resolved[0]).toMatchObject({ fromCharacter: '甲', toCharacter: '乙', relation: '旧友' });
  });

  it('requires both endpoints in the active scene and lets a deleted tombstone suppress the card', () => {
    const characters = [cast('a', '甲', 'b'), cast('b', '乙')];
    expect(resolveEffectiveCharacterRelationships(characters, [], { relevantNames: [] })).toEqual([]);
    expect(resolveEffectiveCharacterRelationships(characters, [], { relevantNames: ['甲'] })).toEqual([]);
    const resolved = resolveEffectiveCharacterRelationships(characters, [{
      id: 'deleted', fromCharacter: '甲', toCharacter: '乙', relation: '', description: '', atChapter: 12, deleted: true, locked: true,
    }], { relevantNames: ['甲', '乙'] });
    expect(resolved).toEqual([]);
  });

  it('canonicalizes analysis ids to the approved cast names', () => {
    const characters = [cast('cast-a', '甲'), cast('cast-b', '乙')];
    const storyCharacters: NovelStoryCharacter[] = [
      { id: 'analysis-a', canonicalId: 'cast-a', name: '甲', role: '配角', profile: '' },
      { id: 'analysis-b', canonicalId: 'cast-b', name: '乙', role: '配角', profile: '' },
    ];
    const resolved = resolveEffectiveCharacterRelationships(characters, [{
      id: 'live', fromCharacter: 'analysis-a', toCharacter: 'analysis-b', relation: '盟友', description: '', atChapter: 2,
    }], { relevantNames: ['甲', '乙'], storyCharacters });
    expect(resolved[0]).toMatchObject({ fromCharacter: '甲', toCharacter: '乙', relation: '盟友' });
  });
});
