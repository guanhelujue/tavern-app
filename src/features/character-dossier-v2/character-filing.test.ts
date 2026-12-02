import { describe, expect, it } from 'vitest';
import { createEmptyStoryAnalysis } from '@/constants/novel-story-state';
import { createEmptyCastCharacter } from '@/services/novel-create-ai';
import {
  acceptCharacterFilingCandidate, advanceCharacterFiling, createCharacterFilingState,
  getRecentFilingSourceNames, recordCharacterFilingTurn, upsertCharacterFilingCandidate,
  refreshCharacterFiling, dismissCharacterFilingCandidate,
} from './character-filing';

const appeared = { name: '沈砚', aliases: ['阿砚'], kind: 'analysis-character' as const, evidence: '沈砚走进店里。', sourceTurnId: 'turn-1', observedRound: 1 };

describe('character filing candidates', () => {
  it('keeps old candidates without a countdown or automatic dismissal', () => {
    const first = upsertCharacterFilingCandidate(createCharacterFilingState(), appeared, 1);
    const next = advanceCharacterFiling(first, 100);
    expect(next.candidates).toEqual(first.candidates);
    expect(next.exiled).toEqual([]);
    expect(next.round).toBe(100);
  });

  it('requires genuinely newer body evidence after the author ignores a candidate', () => {
    const first = upsertCharacterFilingCandidate(createCharacterFilingState(), appeared, 1);
    const ignored = dismissCharacterFilingCandidate({ ...first, round: 11 }, first.candidates[0].id);
    expect(ignored.candidates).toEqual([]);
    expect(upsertCharacterFilingCandidate(ignored, appeared, 12).candidates).toEqual([]);
    expect(upsertCharacterFilingCandidate(ignored, { ...appeared, sourceTurnId: 'turn-12', observedRound: 12 }, 12).candidates).toHaveLength(1);
  });

  it('does not revive ignored evidence through a known alias', () => {
    const first = upsertCharacterFilingCandidate(createCharacterFilingState(), appeared, 1);
    const ignored = dismissCharacterFilingCandidate(first, first.candidates[0].id);
    expect(upsertCharacterFilingCandidate(ignored, { name: '阿砚', kind: 'analysis-character', evidence: '旧资料', observedRound: 1 }, 2).candidates).toEqual([]);
  });

  it('uses the latest ignore round for revival checks', () => {
    const first = upsertCharacterFilingCandidate(createCharacterFilingState(), appeared, 1);
    const ignored = dismissCharacterFilingCandidate(first, first.candidates[0].id);
    const revived = upsertCharacterFilingCandidate(ignored, { ...appeared, sourceTurnId: 'turn-12', observedRound: 12 }, 12);
    const ignoredAgain = dismissCharacterFilingCandidate({ ...revived, round: 22 }, revived.candidates[0].id);
    expect(upsertCharacterFilingCandidate(ignoredAgain, { ...appeared, sourceTurnId: 'turn-12', observedRound: 12 }, 23).candidates).toEqual([]);
  });

  it('deduplicates appeared names and aliases against approved cast', () => {
    const analysis = { ...createEmptyStoryAnalysis(1), characters: [
      { id: 'a', name: '沈砚', aliases: ['阿砚'], role: '配角', profile: '雨夜出现' },
      { id: 'b', name: '阿砚', role: '配角', profile: '同一人' },
    ] };
    const state = refreshCharacterFiling(createCharacterFilingState(), { round: 3, analysis, cast: [] });
    expect(state.candidates).toHaveLength(1);
    const approved = refreshCharacterFiling(state, { round: 4, analysis, cast: [{ ...createEmptyCastCharacter(), name: '沈砚', aliases: ['阿砚'] }] });
    expect(approved.candidates).toEqual([]);
  });

  it('keeps static and analyzed off-cast relationships out of the filing pool', () => {
    const cast = [{ ...createEmptyCastCharacter(), id: 'source', name: '陆昭', relations: [{ id: 'r', targetName: '黑衣人', label: '宿敌' }] }];
    const analysis = { ...createEmptyStoryAnalysis(1), relationships: [{ id: 'r2', atChapter: 1, fromCharacter: 'source', toCharacter: '新敌', relation: '追杀', description: '' }] };
    const state = refreshCharacterFiling(createCharacterFilingState(), { round: 3, analysis, cast, sourceCharacterNames: ['陆昭'] });
    expect(state.candidates).toEqual([]);
  });

  it('removes legacy relation-only candidates when refreshing the pool', () => {
    const state = upsertCharacterFilingCandidate(createCharacterFilingState(), { name: '未出场的人', kind: 'offcast-relation', evidence: '顺口提及' });
    const next = refreshCharacterFiling(state, { round: 2, cast: [], analysis: createEmptyStoryAnalysis(1) });
    expect(next.candidates).toEqual([]);
  });

  it('accepts a candidate and prevents its old evidence from reappearing', () => {
    const first = upsertCharacterFilingCandidate(createCharacterFilingState(), appeared, 1);
    const accepted = acceptCharacterFilingCandidate({ ...first, round: 1 }, first.candidates[0].id);
    expect(accepted.candidates).toEqual([]);
    expect(upsertCharacterFilingCandidate(accepted, appeared, 2).candidates).toEqual([]);
  });

  it('ignores stale analysis and preserves the last completed AI refresh marker', () => {
    const state = { ...createCharacterFilingState(), lastRefreshRound: 4 };
    const analysis = { ...createEmptyStoryAnalysis(1), characters: [{ id: 'old', name: '旧人', role: '配角', profile: '旧', stale: true }] };
    const next = refreshCharacterFiling(state, { round: 10, analysis, cast: [] });
    expect(next.candidates).toEqual([]);
    expect(next.lastRefreshRound).toBe(4);
  });

  it('records successful turns once and resolves recent names', () => {
    const cast = [{ ...createEmptyCastCharacter(), name: '陆昭', aliases: ['昭昭'] }];
    const first = recordCharacterFilingTurn(createCharacterFilingState(), 'turn-1', '昭昭走进雨里。', cast);
    const retried = recordCharacterFilingTurn(first, 'turn-1', '陆昭停下。', cast);
    expect(retried.round).toBe(1);
    expect(retried.recentTurns[0].text).toBe('陆昭停下。');
    expect(getRecentFilingSourceNames(retried, cast)).toEqual(['陆昭']);
    expect(recordCharacterFilingTurn(retried, 'blank', '   ', cast).round).toBe(1);
  });
});
