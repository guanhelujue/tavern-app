import { describe, expect, it } from 'vitest';
import type { NovelCharacterDossier, NovelCastCharacter } from '@/types/tavern';
import { castFromDossier, dossierFromCast } from '@/utils/novel-dossiers';
import { resolveCharacterContextMode } from './character-usage';

function character(overrides: Partial<NovelCastCharacter> = {}): NovelCastCharacter {
  return {
    id: 'cast-a', name: '沈砚', aliases: ['阿砚'], profession: '捕快', age: '25', gender: '男',
    height: '', weight: '', appearance: '眉骨有疤', personality: '谨慎', speechStyle: '短句',
    background: '清河人', motive: '查案', ...overrides,
  };
}

describe('character usage metadata', () => {
  it('prefers an explicit context mode without changing protagonist identity', () => {
    expect(resolveCharacterContextMode({ contextMode: 'resident', isProtagonist: false })).toBe('resident');
    expect(resolveCharacterContextMode({ contextMode: 'onDemand', isProtagonist: true })).toBe('onDemand');
    expect(resolveCharacterContextMode({ isProtagonist: true })).toBe('resident');
    expect(resolveCharacterContextMode({ isProtagonist: false })).toBe('onDemand');
  });

  it('preserves usage metadata through cast/dossier round trips', () => {
    const source = character({ contextMode: 'resident', relatedVolumeIds: ['v1', 'v2'] });
    const dossier = dossierFromCast(source);
    const restored = castFromDossier(dossier, undefined, source);
    expect(restored.contextMode).toBe('resident');
    expect(restored.relatedVolumeIds).toEqual(['v1', 'v2']);
  });

  it('does not infer usage metadata from dossier prose or turn a resident antagonist into a protagonist', () => {
    const dossier: NovelCharacterDossier = {
      id: 'dossier-a', castId: 'cast-a', name: '闻九', aliases: [],
      content: '姓名：闻九\n身份：反派\n职业：信使', experience: '', experienceDraft: '', enabled: true,
      updatedAt: '',
    };
    const restored = castFromDossier(dossier, undefined, character({ id: 'cast-a', name: '闻九', isProtagonist: false, contextMode: 'resident' }));
    expect(restored.isProtagonist).toBe(false);
    expect(restored.contextMode).toBe('resident');
  });
});
