import { IDBFactory } from 'fake-indexeddb';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createEmptyStoryAnalysis } from '@/constants/novel-story-state';
import type { Novel } from '@/types/tavern';
import type { SupportingCharacterCandidate } from '@/services/novel-create-ai';

const identifyMock = vi.hoisted(() => vi.fn(async (): Promise<SupportingCharacterCandidate[]> => []));

(globalThis as typeof globalThis & { __DEV__?: boolean }).__DEV__ = false;
vi.mock('@react-native-async-storage/async-storage', () => ({ default: { getItem: vi.fn(async () => null), setItem: vi.fn(async () => undefined), removeItem: vi.fn(async () => undefined) } }));
vi.mock('react-native', () => ({ Platform: { OS: 'web', select: (v: Record<string, unknown>) => v.web ?? v.default }, AppState: { addEventListener: vi.fn(() => ({ remove: vi.fn() })) }, InteractionManager: { runAfterInteractions: (task: () => void) => task() }, NativeModules: {}, Alert: { alert: vi.fn() }, Linking: { openURL: vi.fn() }, Dimensions: { get: vi.fn(() => ({ width: 1200, height: 800 })) }, StyleSheet: { create: (v: unknown) => v } }));
vi.mock('expo-secure-store', () => ({ getItemAsync: vi.fn(async () => null), setItemAsync: vi.fn(), deleteItemAsync: vi.fn() }));
vi.mock('expo-document-picker', () => ({ getDocumentAsync: vi.fn() }));
vi.mock('expo-sharing', () => ({ isAvailableAsync: vi.fn(async () => false), shareAsync: vi.fn() }));
vi.mock('expo-file-system/legacy', () => ({ EncodingType: { UTF8: 'utf8' }, cacheDirectory: null, documentDirectory: null }));
vi.mock('expo-image-picker', () => ({ launchImageLibraryAsync: vi.fn(), MediaTypeOptions: {} }));
vi.mock('expo-media-library', () => ({ Asset: {}, requestPermissionsAsync: vi.fn() }));
vi.mock('@/db/migration-coordinator', () => ({ runMigrationCoordinator: vi.fn(async () => ({ status: 'web-fallback' })) }));
vi.mock('expo-sqlite', () => ({ openDatabaseSync: vi.fn(), openDatabaseAsync: vi.fn() }));
vi.mock('@/services/novel-create-ai', async () => {
  const actual = await vi.importActual<typeof import('@/services/novel-create-ai')>('@/services/novel-create-ai');
  return { ...actual, identifySupportingCharacterCandidates: identifyMock };
});

function novel(overrides: Partial<Novel> = {}): Novel {
  return {
    id: 'filing-test', name: '测试', shortIntro: '', detailedIntro: '', systemPrompt: '', writingStyle: '', shortTermMemoryPrompt: '', midTermMemoryPrompt: '', longTermMemoryPrompt: '', playerName: '', playerPersona: '', playerMotive: '', playerProfession: '', playerAge: '', playerGender: '', playerHeight: '', playerWeight: '', playerAppearance: '', playerPersonality: '', playerSpeechStyle: '', playerBackground: '', playerHabits: '', playerStrengths: '', playerWeaknesses: '', playerSecrets: '', worldName: '', worldEra: '', worldConflict: '', worldTone: '', mainPlot: '', initialStoryState: '', gameRules: '', autoSuggestRoutes: false, relationGraphEnabled: true, characterCardAppearanceId: '', cast: [], characterDossiers: [], loreEntries: [], relationGraphs: [], openingMessage: '', defaultModelId: '', chapters: [], novelGenerationJobs: [], outline: { summary: '', volumes: [], updatedAt: '' }, novelStoryAnalysis: createEmptyStoryAnalysis(0), ...overrides,
  } as Novel;
}

describe('store character filing lifecycle', () => {
  beforeEach(() => { vi.resetModules(); vi.stubGlobal('indexedDB', new IDBFactory()); identifyMock.mockReset(); identifyMock.mockResolvedValue([]); });

  const candidate = (name: string, quote: string) => ({ name, evidence: [quote] });
  async function loadStore(item: Novel) {
    const { useTavernStore } = await import('./tavern-store');
    await vi.waitFor(() => expect(['pending', 'migrating']).not.toContain(useTavernStore.getState().databaseMode));
    useTavernStore.setState({ novels: [item] });
    return useTavernStore;
  }

  it('persists ten successful turns, ignores regen count, and keeps filing turns in sync', async () => {
    const useTavernStore = await loadStore(novel());
    const store = useTavernStore.getState();
    store.initializeNovelCharacterFiling('filing-test');
    for (let index = 0; index < 10; index += 1) store.recordNovelCharacterFilingTurn('filing-test', `turn-${index}`, `正文 ${index}`);
    store.recordNovelCharacterFilingTurn('filing-test', 'turn-9', 'regen正文');
    const saved = useTavernStore.getState().novels[0];
    expect(saved.characterFiling?.round).toBe(10);
    expect(saved.characterFiling?.processedTurnIds).toHaveLength(10);
    expect(saved.characterFiling?.recentTurns.at(-1)?.text).toBe('regen正文');
    await store.refreshNovelCharacterFiling('filing-test');
  });

  it('does not create a cast while syncing an analysis-only person', async () => {
    const item = novel({ novelStoryAnalysis: { ...createEmptyStoryAnalysis(1), characters: [{ id: 'analysis-1', name: '候选人', role: '配角', profile: '正文出现' }] } });
    const useTavernStore = await loadStore(item);
    const report = useTavernStore.getState().syncNovelKnowledgeBase('filing-test');
    const saved = useTavernStore.getState().novels[0];
    expect(report.addedCast).toBe(0);
    expect(saved.cast).toHaveLength(0);
  });

  it('restores a missed round-10 refresh exactly once and commits round 10', async () => {
    identifyMock.mockResolvedValueOnce([candidate('候选人', '候选人出现')]);
    const item = novel({ characterFiling: { round: 10, lastRefreshRound: 0, candidates: [], exiled: [], processedTurnIds: ['turn-10'], recentTurns: [{ id: 'turn-10', round: 10, text: '候选人出现' }] } });
    const useTavernStore = await loadStore(item);
    useTavernStore.getState().initializeNovelCharacterFiling('filing-test');
    await vi.waitFor(() => expect(identifyMock).toHaveBeenCalled());
    await vi.waitFor(() => expect(useTavernStore.getState().novels[0].characterFiling?.lastRefreshRound).toBe(10));
    expect(identifyMock).toHaveBeenCalledTimes(1);
  });

  it('does not reinsert a resolved old candidate after regeneration and analyzes the new batch', async () => {
    let resolve!: (value: SupportingCharacterCandidate[]) => void;
    identifyMock.mockImplementationOnce(() => new Promise((r) => { resolve = r; }));
    const item = novel({ characterFiling: { round: 10, lastRefreshRound: 0, candidates: [], exiled: [], processedTurnIds: ['turn-10'], recentTurns: [{ id: 'turn-10', round: 10, text: '旧人出现' }] } });
    const useTavernStore = await loadStore(item);
    useTavernStore.getState().initializeNovelCharacterFiling('filing-test');
    await vi.waitFor(() => expect(identifyMock).toHaveBeenCalled());
    useTavernStore.getState().recordNovelCharacterFilingTurn('filing-test', 'turn-10', '新人出现');
    resolve([candidate('旧人', '旧人出现')]);
    await vi.waitFor(() => expect(useTavernStore.getState().novels[0].characterFiling?.lastRefreshRound).toBe(10));
    expect(useTavernStore.getState().novels[0].characterFiling?.candidates.map((entry) => entry.name)).not.toContain('旧人');
  });

  it('catches up a refresh crossing round 20 and commits the newer boundary', async () => {
    let resolve!: (value: SupportingCharacterCandidate[]) => void;
    identifyMock.mockImplementationOnce(() => new Promise((r) => { resolve = r; })).mockResolvedValueOnce([candidate('第二批', '正文 20')]);
    const item = novel({ characterFiling: { round: 10, lastRefreshRound: 10, candidates: [], exiled: [], processedTurnIds: ['turn-10'], recentTurns: [{ id: 'turn-10', round: 10, text: '旧批次正文' }] } });
    const useTavernStore = await loadStore(item);
    const refresh = useTavernStore.getState().refreshNovelCharacterFiling('filing-test');
    for (let round = 11; round <= 20; round += 1) useTavernStore.getState().recordNovelCharacterFilingTurn('filing-test', `turn-${round}`, `正文 ${round}`);
    await vi.waitFor(() => expect(identifyMock).toHaveBeenCalled());
    resolve([]);
    await refresh;
    await vi.waitFor(() => expect(useTavernStore.getState().novels[0].characterFiling?.lastRefreshRound).toBe(20));
    expect(identifyMock.mock.calls.length).toBeGreaterThanOrEqual(1);
  });

  it('keeps lastRefreshRound and records refreshError when the recognizer rejects', async () => {
    identifyMock.mockRejectedValueOnce(new Error('识别失败'));
    const item = novel({ characterFiling: { round: 10, lastRefreshRound: 0, candidates: [], exiled: [], processedTurnIds: ['turn-10'], recentTurns: [{ id: 'turn-10', round: 10, text: '正文' }] } });
    const useTavernStore = await loadStore(item);
    useTavernStore.getState().initializeNovelCharacterFiling('filing-test');
    await vi.waitFor(() => expect(useTavernStore.getState().novels[0].characterFiling?.refreshError).toBe('识别失败'));
    expect(useTavernStore.getState().novels[0].characterFiling?.lastRefreshRound).toBe(0);
  });

  it('can retry a failed refresh and clears the error after success', async () => {
    identifyMock.mockRejectedValueOnce(new Error('暂时失败')).mockResolvedValueOnce([]);
    const item = novel({ characterFiling: { round: 10, lastRefreshRound: 0, candidates: [], exiled: [], processedTurnIds: ['turn-10'], recentTurns: [{ id: 'turn-10', round: 10, text: '正文' }], refreshError: '旧错误' } });
    const useTavernStore = await loadStore(item);
    await expect(useTavernStore.getState().refreshNovelCharacterFiling('filing-test')).rejects.toThrow('暂时失败');
    await useTavernStore.getState().refreshNovelCharacterFiling('filing-test');
    expect(useTavernStore.getState().novels[0].characterFiling?.refreshError).toBeUndefined();
  });
});
