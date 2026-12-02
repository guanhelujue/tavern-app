import type { NovelCastCharacter, NovelStoryAnalysis } from './tavern';

export type CharacterFilingCandidateKind = 'analysis-character' | 'offcast-relation';

export type CharacterFilingEvidence = {
  kind: CharacterFilingCandidateKind;
  sourceCharacterId?: string;
  sourceCharacterName?: string;
  sourceTurnId?: string;
  observedRound?: number;
  text: string;
  key: string;
};

export type CharacterFilingCandidate = {
  id: string;
  name: string;
  aliases: string[];
  firstSeenRound: number;
  lastSeenRound: number;
  evidence: CharacterFilingEvidence[];
};

export type CharacterFilingState = {
  round: number;
  lastRefreshRound: number;
  candidates: CharacterFilingCandidate[];
  exiled: { id: string; nameKey: string; exiledRound: number; evidenceKeys: string[] }[];
  processedTurnIds: string[];
  recentTurns: { id: string; round: number; text: string }[];
  refreshError?: string;
};

export type CharacterFilingInput = {
  round: number;
  analysis: Pick<NovelStoryAnalysis, 'characters' | 'relationships'>;
  cast: readonly NovelCastCharacter[];
  sourceCharacterNames?: readonly string[];
  sourceTurnId?: string;
  observedRound?: number;
};

export type CharacterFilingCandidatePatch = {
  name: string;
  aliases?: string[];
  kind: CharacterFilingCandidateKind;
  sourceCharacterId?: string;
  sourceCharacterName?: string;
  sourceTurnId?: string;
  observedRound?: number;
  evidence: string;
};
