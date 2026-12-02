import { describe, expect, it, vi } from 'vitest';
import 'fake-indexeddb/auto';
import type { Novel, NovelChapter, NovelLoreEntry } from '@/types/tavern';

const storage = vi.hoisted(() => ({ fail: false, values: new Map<string, string>() }));
const durable = vi.hoisted(() => ({ fail: false }));

(globalThis as typeof globalThis & { __DEV__?: boolean }).__DEV__ = false;
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: {
    getItem: vi.fn(async (name: string) => storage.values.get(name) ?? null),
    setItem: vi.fn(async (name: string, value: string) => {
      if (storage.fail) throw new Error('storage unavailable');
      storage.values.set(name, value);
    }),
    removeItem: vi.fn(async (name: string) => { storage.values.delete(name); }),
  },
}));
vi.mock('@/services/web-novel-repository', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/services/web-novel-repository')>();
  return {
    ...actual,
    commitWorkspacePatch: vi.fn(async (...args: Parameters<typeof actual.commitWorkspacePatch>) => {
      if (durable.fail) throw new Error('storage unavailable');
      return actual.commitWorkspacePatch(...args);
    }),
  };
});
vi.mock('react-native', () => ({
  Platform: { OS: 'web', select: (values: Record<string, unknown>) => values.web ?? values.default },
  AppState: { addEventListener: vi.fn(() => ({ remove: vi.fn() })) },
  InteractionManager: { runAfterInteractions: (task: () => void) => task() },
  NativeModules: {}, Alert: { alert: vi.fn() }, Linking: { openURL: vi.fn() },
  Dimensions: { get: vi.fn(() => ({ width: 390, height: 844 })) }, StyleSheet: { create: (value: unknown) => value },
}));
vi.mock('expo-secure-store', () => ({ getItemAsync: vi.fn(async () => null), setItemAsync: vi.fn(), deleteItemAsync: vi.fn() }));
vi.mock('expo-document-picker', () => ({ getDocumentAsync: vi.fn() }));
vi.mock('expo-sharing', () => ({ isAvailableAsync: vi.fn(async () => false), shareAsync: vi.fn() }));
vi.mock('expo-file-system/legacy', () => ({
  EncodingType: { UTF8: 'utf8' }, cacheDirectory: null, documentDirectory: null,
  StorageAccessFramework: {}, readAsStringAsync: vi.fn(), writeAsStringAsync: vi.fn(),
}));
vi.mock('expo-image-picker', () => ({ launchImageLibraryAsync: vi.fn(), MediaTypeOptions: {} }));
vi.mock('expo-media-library', () => ({ Asset: {}, requestPermissionsAsync: vi.fn() }));
vi.mock('@/db/database', () => ({ getAppDatabase: vi.fn(async () => { throw new Error('SQLite unavailable in web test'); }) }));
vi.mock('@/db/migration-coordinator', () => ({ runMigrationCoordinator: vi.fn(async () => ({ status: 'web-fallback' })) }));
vi.mock('@/services/novel-rewrite-pipeline', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/services/novel-rewrite-pipeline')>(), auditRewriteChapter: vi.fn(), reviseRewriteChapter: vi.fn(),
}));

vi.mock('@/features/novel-knowledge/lore-generation', () => ({
  generateLoreSummary: vi.fn(async ({ entry }: { entry: NovelLoreEntry }) => {
    const { buildLoreSummarySourceHash } = await import('@/utils/novel-lore');
    return { aiSummary: { text: '旧约要求渡船在日落前归港。', sourceHash: buildLoreSummarySourceHash(entry) }, usage: { completionTokens: 12 } };
  }),
}));

function chapter(content: string): NovelChapter {
  return { id: 'web-chapter', index: 1, title: '一', summary: '', goal: '', content,
    contentStatus: 'loaded', status: 'draft', createdAt: '2026-11-13T00:00:00Z', updatedAt: '2026-11-13T00:00:00Z' };
}

function novel(chapterValue: NovelChapter): Novel {
  return { id: 'web-novel', name: 'Web 保存测试', chapters: [chapterValue], cast: [], loreEntries: [],
    characterDossiers: [], foreshadowings: [], audits: [], outlineVersions: [], outlineProposals: [],
    chapterBackups: [], dialogueSamples: [], styleFeatures: [], createdAt: chapterValue.createdAt, updatedAt: chapterValue.updatedAt,
    shortIntro: '', detailedIntro: '', systemPrompt: '', writingStyle: '', shortTermMemoryPrompt: '', midTermMemoryPrompt: '', longTermMemoryPrompt: '',
    playerProfession: '', playerAge: '', playerGender: '', playerHeight: '', playerWeight: '', playerAppearance: '', playerPersonality: '', playerSpeechStyle: '', playerBackground: '', playerHabits: '', playerStrengths: '', playerWeaknesses: '', playerSecrets: '',
    playerName: '', playerPersona: '', playerMotive: '', worldName: '', worldEra: '', worldConflict: '', worldTone: '', mainPlot: '', initialStoryState: '', gameRules: '',
    defaultModelId: '', autoSuggestRoutes: false, relationGraphEnabled: false, characterCardAppearanceId: '', relationGraphs: [], openingMessage: '', statusBar: '', chatBackgroundOpacity: 0.35, isDraft: false, createStep: 3,
  };
}

describe('web durable chapter saves', () => {
  it('keeps memory unchanged when durable storage fails, then publishes after retry', async () => {
    const { useTavernStore: store } = await import('./tavern-store');
    await vi.waitFor(() => expect(store.getState().databaseMode).toBe('web-fallback'));
    const { commitWorkspacePatch } = await import('@/services/web-novel-repository');
    const original = chapter('原正文');
    await commitWorkspacePatch({}, { novels: [novel(original)] });
    store.setState({ databaseMode: 'web-fallback', novels: [novel(original)] });
    durable.fail = true;
    await expect(store.getState().saveNovelChapter('web-novel', { ...original, content: '失败修订' })).rejects.toThrow('storage unavailable');
    expect(store.getState().novels[0].chapters![0].content).toBe('原正文');
    durable.fail = false;
    await store.getState().saveNovelChapter('web-novel', { ...original, content: '成功修订' });
    expect(store.getState().novels[0].chapters![0].content).toBe('成功修订');
  });
  it('persists an automatic lore summary through the durable command boundary without requesting it again for an unrelated save', async () => {
    const { useTavernStore: store } = await import('./tavern-store');
    const { waitForNovelCommands } = await import('@/application/novel-command');
    const { loadWorkspace, commitWorkspacePatch } = await import('@/services/web-novel-repository');
    const { generateLoreSummary } = await import('@/features/novel-knowledge/lore-generation');
    const active = Object.values(store.getState().providers).find(provider => provider.isActive)!;
    const book = { ...novel(chapter('原正文')), id: 'web-lore' };
    await commitWorkspacePatch({}, { novels: [book] });
    store.setState({ databaseMode: 'web-fallback', novels: [book],
      providers: { ...store.getState().providers, [active.id]: { ...active, apiKey: 'test-only-key' } },
      generationSettings: { ...store.getState().generationSettings, utilityProviderId: active.id, utilityModelId: active.selectedModel },
    });
    vi.mocked(generateLoreSummary).mockClear();
    const entry: NovelLoreEntry = { id: 'long-rule', type: 'lore', name: '渡船旧约', aliases: [], content: '日落前必须归港。'.repeat(40), enabled: true, updatedAt: '2026-11-25' };
    store.getState().updateNovelLoreEntries('web-lore', [entry]);
    await vi.waitFor(() => expect(store.getState().novels[0].loreEntries[0].aiSummary?.text).toBe('旧约要求渡船在日落前归港。'));
    await waitForNovelCommands('web-lore');
    expect((await loadWorkspace()).novels?.find(book => book.id === 'web-lore')?.loreEntries[0].aiSummary?.text).toBe('旧约要求渡船在日落前归港。');
    store.getState().updateNovelLoreEntries('web-lore', latest => [...latest, { ...entry, id: 'short-rule', name: '招牌', content: '旧书坊', updatedAt: '2026-11-26' }]);
    await waitForNovelCommands('web-lore');
    expect(generateLoreSummary).toHaveBeenCalledTimes(1);
  });

});
