import type { NovelCastCharacter } from '@/types/tavern';
import type {
  CharacterFilingCandidate,
  CharacterFilingCandidatePatch,
  CharacterFilingEvidence,
  CharacterFilingInput,
  CharacterFilingState,
} from '@/types/character-filing';
export type {
  CharacterFilingCandidate,
  CharacterFilingCandidateKind,
  CharacterFilingCandidatePatch,
  CharacterFilingEvidence,
  CharacterFilingInput,
  CharacterFilingState,
} from '@/types/character-filing';

export function createCharacterFilingState(): CharacterFilingState {
  return { round: 0, lastRefreshRound: 0, candidates: [], exiled: [], processedTurnIds: [], recentTurns: [] };
}

function key(value: string): string {
  return value.trim().toLocaleLowerCase();
}

function names(candidate: Pick<CharacterFilingCandidate, 'name' | 'aliases'>): string[] {
  return [candidate.name, ...candidate.aliases].map(key).filter(Boolean);
}

function evidenceKey(patch: CharacterFilingCandidatePatch): string {
  return [patch.kind, patch.sourceCharacterId ?? '', key(patch.name), key(patch.evidence)].join('|');
}

function stableId(value: string): string {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}

function hasCastName(cast: readonly NovelCastCharacter[], name: string): boolean {
  const needle = key(name);
  return cast.some((item) => [item.id, item.name, ...(item.aliases ?? [])].some((value) => key(value) === needle));
}

function upsertCandidate(state: CharacterFilingState, patch: CharacterFilingCandidatePatch, round: number): CharacterFilingState {
  const nameKey = key(patch.name);
  if (!nameKey) return state;
  const incomingNames = new Set([patch.name, ...(patch.aliases ?? [])].map(key).filter(Boolean));
  const evidence = evidenceKey(patch);
  const priorExiles = state.exiled.filter((item) => item.evidenceKeys.includes(evidence) || incomingNames.has(item.nameKey));
  const latestExileRound = Math.max(-1, ...priorExiles.map((item) => item.exiledRound));
  const canRevive = patch.kind === 'analysis-character'
    && Boolean(patch.sourceTurnId)
    && (patch.observedRound ?? round) > latestExileRound;
  if (priorExiles.length && !canRevive) return state;
  const index = state.candidates.findIndex((item) => names(item).some((candidateName) => incomingNames.has(candidateName)));
  const item: CharacterFilingEvidence = {
    kind: patch.kind,
    sourceCharacterId: patch.sourceCharacterId,
    sourceCharacterName: patch.sourceCharacterName,
    sourceTurnId: patch.sourceTurnId,
    observedRound: patch.observedRound,
    text: patch.evidence.trim(),
    key: evidence,
  };
  if (index < 0) {
    return {
      ...state,
      candidates: [...state.candidates, {
        // Identity is name-based so a later, genuinely new evidence row updates
        // the same candidate instead of creating a second card.
        id: `filing-${stableId(nameKey)}`,
        name: patch.name.trim(),
        aliases: [...new Set((patch.aliases ?? []).map((value) => value.trim()).filter(Boolean))],
        firstSeenRound: round,
        lastSeenRound: round,
        evidence: [item],
      }],
    };
  }
  const current = state.candidates[index];
  const mergedAliases = [...new Set([...current.aliases, patch.name, ...(patch.aliases ?? [])].map((value) => value.trim()).filter((value) => value && key(value) !== key(current.name)))];
  const evidenceRows = current.evidence.some((row) => row.key === evidence)
    ? current.evidence
    : [...current.evidence, item].slice(-12);
  return {
    ...state,
    candidates: state.candidates.map((row, rowIndex) => rowIndex === index
      ? { ...row, aliases: mergedAliases, lastSeenRound: evidenceRows.length === current.evidence.length ? row.lastSeenRound : round, evidence: evidenceRows }
      : row),
  };
}

export function upsertCharacterFilingCandidate(
  state: CharacterFilingState,
  patch: CharacterFilingCandidatePatch,
  round = state.round,
): CharacterFilingState {
  return upsertCandidate(state, patch, round);
}

export function refreshCharacterFiling(
  state: CharacterFilingState,
  input: CharacterFilingInput,
): CharacterFilingState {
  const cast = input.cast;
  let next: CharacterFilingState = {
    ...state,
    round: input.round,
    // A candidate accepted or created elsewhere must not remain pending.
    candidates: state.candidates.filter((candidate) => candidate.evidence.some(row => row.kind === 'analysis-character') && !names(candidate).some((candidateName) => cast.some((item) => [item.id, item.name, ...(item.aliases ?? [])].some((value) => key(value) === candidateName)))),
  };
  const known = new Set<string>();
  for (const character of input.analysis.characters) {
    if (character.stale || !character.name.trim() || hasCastName(cast, character.name)) continue;
    const candidateKey = key(character.name);
    if (known.has(candidateKey)) continue;
    known.add(candidateKey);
    next = upsertCandidate(next, {
      name: character.name,
      aliases: character.aliases ?? [],
      kind: 'analysis-character',
      sourceCharacterId: character.id,
      sourceCharacterName: character.name,
      evidence: character.profile || character.background || character.appearance || character.role,
      sourceTurnId: input.sourceTurnId,
      observedRound: input.observedRound ?? input.round,
    }, input.round);
  }
  return next;
}

export function advanceCharacterFiling(state: CharacterFilingState, round: number, _cast: readonly NovelCastCharacter[] = []): CharacterFilingState {
  // Candidates remain reviewable until the author explicitly ignores them.
  // Low-frequency characters are a presentation concern (history section), not
  // a countdown-driven data mutation.
  return { ...state, round };
}

export function dismissCharacterFilingCandidate(state: CharacterFilingState, candidateId: string): CharacterFilingState {
  const candidate = state.candidates.find((item) => item.id === candidateId);
  if (!candidate) return state;
  return {
    ...state,
    candidates: state.candidates.filter((item) => item.id !== candidateId),
    exiled: [...state.exiled, ...names(candidate).map((nameKey) => ({ id: candidate.id, nameKey, exiledRound: state.round, evidenceKeys: candidate.evidence.map((row) => row.key) }))],
  };
}

export function acceptCharacterFilingCandidate(state: CharacterFilingState, candidateId: string): CharacterFilingState {
  return dismissCharacterFilingCandidate(state, candidateId);
}

export function getRecentFilingSourceNames(
  state: CharacterFilingState,
  cast: readonly NovelCastCharacter[],
): string[] {
  return cast
    .filter((character) => {
      const namesToFind = [character.name, ...(character.aliases ?? [])].map(key).filter(Boolean);
      return state.recentTurns.some((turn) => {
        const text = key(turn.text);
        return namesToFind.some((name) => text.includes(name));
      });
    })
    .map((character) => character.name)
    .filter(Boolean);
}

export function recordCharacterFilingTurn(
  state: CharacterFilingState,
  turnId: string,
  text: string,
  cast: readonly NovelCastCharacter[],
): CharacterFilingState {
  if (!turnId.trim() || !text.trim()) return state;
  if (state.processedTurnIds.includes(turnId)) {
    return {
      ...state,
      recentTurns: state.recentTurns.map((turn) => turn.id === turnId ? { ...turn, text } : turn),
    };
  }
  const round = state.round + 1;
  const recentTurns = [...state.recentTurns, { id: turnId, round, text }].slice(-10);
  const next = { ...state, round, processedTurnIds: [...state.processedTurnIds, turnId], recentTurns };
  return advanceCharacterFiling(next, round, cast);
}
