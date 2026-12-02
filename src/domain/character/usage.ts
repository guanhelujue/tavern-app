import type { NovelCastCharacter } from '@/types/tavern';

export type CharacterUsageSettings = {
  contextMode: 'resident' | 'onDemand';
  relatedVolumeIds: string[];
};

export function resolveCharacterContextMode(
  character?: Pick<NovelCastCharacter, 'contextMode' | 'isProtagonist'>,
): CharacterUsageSettings['contextMode'] {
  if (character?.contextMode === 'resident' || character?.contextMode === 'onDemand') {
    return character.contextMode;
  }
  return character?.isProtagonist ? 'resident' : 'onDemand';
}
