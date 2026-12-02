import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Novel, NovelCastCharacter } from '@/types/tavern';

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

function character(overrides: Partial<NovelCastCharacter> = {}): NovelCastCharacter {
  return {
    id: 'cast-a', name: '沈砚', aliases: ['旧称'], profession: '捕快', age: '25', gender: '男',
    height: '', weight: '', appearance: '旧外貌', personality: '谨慎', speechStyle: '短句',
    background: '清河人', motive: '查案', ...overrides,
  };
}

function novel(overrides: Partial<Novel> = {}): Novel {
  return {
    id: 'usage-test', name: '测试', shortIntro: '', detailedIntro: '', systemPrompt: '', writingStyle: '',
    shortTermMemoryPrompt: '', midTermMemoryPrompt: '', longTermMemoryPrompt: '', playerName: '', playerPersona: '',
    playerMotive: '', playerProfession: '', playerAge: '', playerGender: '', playerHeight: '', playerWeight: '',
    playerAppearance: '', playerPersonality: '', playerSpeechStyle: '', playerBackground: '', playerHabits: '',
    playerStrengths: '', playerWeaknesses: '', playerSecrets: '', worldName: '', worldEra: '', worldConflict: '',
    worldTone: '', mainPlot: '', initialStoryState: '', gameRules: '', autoSuggestRoutes: false, relationGraphEnabled: true,
    characterCardAppearanceId: '', cast: [], characterDossiers: [], loreEntries: [], relationGraphs: [], openingMessage: '',
    defaultModelId: '', chapters: [], novelGenerationJobs: [], outline: { summary: '', volumes: [], updatedAt: '' }, ...overrides,
  } as Novel;
}

describe('store character usage metadata', () => {
  beforeEach(() => vi.resetModules());

  it('keeps an explicitly removed protagonist flag across later normalization', async () => {
    const { useTavernStore } = await import('./tavern-store');
    const item = novel({ playerName: '沈砚', cast: [character({ isProtagonist: true, contextMode: 'resident' })] });
    useTavernStore.setState({ novels: [item] });
    useTavernStore.getState().updateNovelCastCharacters(item.id, [
      { ...item.cast[0], isProtagonist: false, contextMode: 'onDemand' },
    ], { refreshContentFromCast: false });
    useTavernStore.getState().updateNovel(item.id, { name: '修改作品名称' });
    const saved = useTavernStore.getState().novels[0];
    expect(saved.cast[0]).toMatchObject({ isProtagonist: false, contextMode: 'onDemand', aliases: ['旧称'] });
    expect(saved.playerName).toBe('');
  });

  it('still migrates legacy player fields when opening an old work without cast cards', async () => {
    const { useTavernStore } = await import('./tavern-store');
    const item = novel({ playerName: '旧主角', playerProfession: '捕快', cast: [] });
    useTavernStore.setState({ novels: [item] });
    useTavernStore.getState().updateNovel(item.id, { name: '旧作品' });
    expect(useTavernStore.getState().novels[0].cast).toEqual([
      expect.objectContaining({ name: '旧主角', profession: '捕快', isProtagonist: true }),
    ]);
  });

  it('normalizes and preserves valid usage metadata without promoting an antagonist', async () => {
    const { useTavernStore } = await import('./tavern-store');
    const item = novel({ cast: [character({ isProtagonist: false, contextMode: 'resident', relatedVolumeIds: [' v1 ', 'v1', '', 3 as never, 'v2'] })] });
    useTavernStore.setState({ novels: [item] });
    useTavernStore.getState().updateNovelCastCharacters(item.id, item.cast);
    const saved = useTavernStore.getState().novels[0].cast[0];
    expect(saved.contextMode).toBe('resident');
    expect(saved.relatedVolumeIds).toEqual(['v1', 'v2']);
    expect(saved.isProtagonist).toBe(false);
  });

  it('cleans invalid mode and volume ids during the same store rebuild', async () => {
    const { useTavernStore } = await import('./tavern-store');
    const item = novel({ cast: [character({ contextMode: 'future' as never, relatedVolumeIds: [' ', '', 2 as never, 'v3', 'v3'] })] });
    useTavernStore.setState({ novels: [item] });
    useTavernStore.getState().updateNovelCastCharacters(item.id, item.cast);
    const saved = useTavernStore.getState().novels[0].cast[0];
    expect(saved.contextMode).toBeUndefined();
    expect(saved.relatedVolumeIds).toEqual(['v3']);
  });

  it('updates aliases while preserving authored dossier content when refresh is disabled', async () => {
    const { useTavernStore } = await import('./tavern-store');
    const item = novel({
      cast: [character({ aliases: ['旧称'], contextMode: 'resident' })],
      characterDossiers: [{ id: 'dossier-cast-a', castId: 'cast-a', name: '沈砚', aliases: ['旧称'], content: '作者手写档案', experience: '已定稿经历', experienceDraft: '草稿', enabled: false, updatedAt: '' }],
    });
    useTavernStore.setState({ novels: [item] });
    useTavernStore.getState().updateNovelCastCharacters(item.id, [character({ aliases: ['新称'], contextMode: 'resident', appearance: '新外貌' })], { refreshContentFromCast: false });
    const saved = useTavernStore.getState().novels[0];
    expect(saved.cast[0].aliases).toEqual(['新称']);
    expect(saved.characterDossiers[0]).toMatchObject({ content: '作者手写档案', experience: '已定稿经历', experienceDraft: '草稿', enabled: false, aliases: ['新称'] });
  });

  it('refreshes dossier content by default when a cast card is edited', async () => {
    const { useTavernStore } = await import('./tavern-store');
    const item = novel({
      cast: [character({ appearance: '新外貌' })],
      characterDossiers: [{ id: 'dossier-cast-a', castId: 'cast-a', name: '沈砚', aliases: ['旧称'], content: '旧档案', experience: '旧经历', experienceDraft: '', enabled: true, updatedAt: '' }],
    });
    useTavernStore.setState({ novels: [item] });
    useTavernStore.getState().updateNovelCastCharacters(item.id, item.cast);
    const dossier = useTavernStore.getState().novels[0].characterDossiers[0];
    expect(dossier.content).toContain('外貌：新外貌');
    expect(dossier.content).not.toBe('旧档案');
    expect(dossier.experience).toBe('旧经历');
  });

});
