import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Novel, NovelLoreEntry } from '@/types/tavern';

const aggregateState = vi.hoisted(() => ({ rows: [] as Novel[] }));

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
vi.mock('@/db/database', () => ({ getAppDatabase: vi.fn(async () => ({})) }));
vi.mock('@/db/novel-import-repository', () => ({ readPendingNovelImports: vi.fn(async () => []) }));
vi.mock('@/db/novel-read-repository', () => ({ loadAllNovelChapterMetadata: vi.fn(async () => []), loadNovelConversationForPrompt: vi.fn(async () => []), loadNovelMemoryState: vi.fn(async () => ({})) }));
vi.mock('@/db/repositories/story-facts', () => ({ listActiveStoryFacts: vi.fn(async () => []) }));
vi.mock('@/db/repositories/novels', () => ({ getNovel: vi.fn() }));
vi.mock('@/db/novel-repository', () => ({ listNovelAggregates: vi.fn(async () => aggregateState.rows) }));
vi.mock('@/db/repositories/novel-workspace-documents', () => ({ readNovelWorkspaceDocuments: vi.fn(async () => []) }));
vi.mock('@/db/repositories/novel-state-documents', () => ({ loadNovelStateDocuments: vi.fn(async () => ({})) }));
vi.mock('@/db/repositories/novel-lore', () => ({ loadNovelLore: vi.fn(async () => ({ loreEntries: [], loreMaps: [] })) }));
vi.mock('@/db/novel-session-repository', () => ({ readConversationState: vi.fn(async () => null), readSlotBook: vi.fn(async () => null) }));
vi.mock('@/services/novel-recovery', () => ({ scanNovelRecovery: vi.fn(async () => []) }));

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

describe('store lore archive and summary integrity', () => {
  beforeEach(() => { vi.resetModules(); aggregateState.rows = []; });

  it('restores newer native metadata while preserving newer cached edits and legacy records', async () => {
    const { useTavernStore } = await import('./tavern-store');
    const { runMigrationCoordinator } = await import('@/db/migration-coordinator');
    const { getNovel } = await import('@/db/repositories/novels');
    const { serializeNovelMetadata } = await import('@/db/novel-metadata');
    const { buildLoreSummarySourceHash, getLorePromptContent } = await import('@/utils/novel-lore');
    const entry: NovelLoreEntry = { id: 'native-lore', type: 'faction', name: '栖云野', aliases: [], content: '完整档案。'.repeat(100), enabled: true, updatedAt: '2026-11-19' };
    entry.aiSummary = { text: '原生数据库里的摘要', sourceHash: buildLoreSummarySourceHash(entry) };
    const collection = { id: 'custom-native', name: '宗门志', description: '', defaultType: 'faction' as const };
    const cached = novel({ updatedAt: '2026-11-18', loreEntries: [], loreCollections: [] });
    aggregateState.rows = [cached];
    vi.mocked(runMigrationCoordinator).mockResolvedValue({ status: 'validated' });
    const map = { id: 'native-map', target: { kind: 'entry' as const, id: entry.id }, scale: 'region' as const, uri: 'asset://native-map', prompt: '保留地理关系', sourceHash: 'hash', model: 'local', updatedAt: '2026-11-19' };
    vi.mocked(getNovel).mockResolvedValue({ id: cached.id, updatedAt: '2026-11-19', jsonExtra: serializeNovelMetadata({ loreEntries: [entry], loreCollections: [collection], hiddenLoreCollectionIds: ['atlas-world'], loreMaps: [map] }), canonRevision: 0 } as NonNullable<Awaited<ReturnType<typeof getNovel>>>);
    useTavernStore.setState({ novels: [cached], hydrateRecentNovelChapters: vi.fn(async () => undefined) });
    await useTavernStore.getState().retryDatabaseMigration();
    expect(useTavernStore.getState().databaseMode).toBe('sqlite');
    const restored = useTavernStore.getState().novels[0];
    expect(restored.loreEntries[0].content).toBe(entry.content);
    expect(getLorePromptContent(restored.loreEntries[0])).toBe(entry.aiSummary.text);
    expect(restored.loreCollections).toEqual([collection]);
    expect(restored.hiddenLoreCollectionIds).toEqual(['atlas-world']);
    expect(restored.loreMaps).toEqual([map]);
    aggregateState.rows = [{ ...cached, loreEntries: [entry], loreCollections: [collection], hiddenLoreCollectionIds: ['atlas-world'], loreMaps: [map as unknown as NonNullable<Novel['loreMaps']>[number]] }];

    const newer = { ...cached, updatedAt: '2026-11-20', loreEntries: [{ ...entry, content: '更新的人工编辑' }], hiddenLoreCollectionIds: ['atlas-location'] };
    useTavernStore.setState({ novels: [newer] });
    await useTavernStore.getState().retryDatabaseMigration();
    // SQLite is the authoritative source after migration; a newer in-memory
    // cache cannot overwrite the durable archive during cold restore.
    expect(useTavernStore.getState().novels[0].loreEntries[0].content).toBe(entry.content);
    expect(useTavernStore.getState().novels[0].hiddenLoreCollectionIds).toEqual(['atlas-world']);

    vi.mocked(getNovel).mockResolvedValue({ id: cached.id, updatedAt: '2026-11-21', jsonExtra: '{}', canonRevision: 0 } as NonNullable<Awaited<ReturnType<typeof getNovel>>>);
    await useTavernStore.getState().retryDatabaseMigration();
    expect(useTavernStore.getState().novels[0].loreEntries[0].content).toBe(entry.content);
    expect(useTavernStore.getState().novels[0].hiddenLoreCollectionIds).toEqual(['atlas-world']);
  });

  it('merges a foreground toggle and accepted batch with intervening background writes', async () => {
    const { useTavernStore } = await import('./tavern-store');
    const book = novel();
    const entry = (id: string): NovelLoreEntry => ({ id, name: id, type: 'lore', aliases: [], content: id, enabled: true, updatedAt: 'now' });
    useTavernStore.setState({ novels: [book] });
    const update = useTavernStore.getState().updateNovelLoreEntries;
    update(book.id, [entry('original')]);
    const toggle = () => update(book.id, current => current.map(row => row.id === 'original' ? { ...row, enabled: false } : row));
    const accept = () => update(book.id, current => [...current, entry('accepted')]);
    update(book.id, current => [...current, entry('background')]);
    toggle();
    accept();
    expect(useTavernStore.getState().novels[0].loreEntries.map(row => [row.id, row.enabled])).toEqual([
      ['original', false], ['background', true], ['accepted', true],
    ]);
  });

  it('preserves the archive on a failed read and restores it on retry', async () => {
    const { useTavernStore } = await import('./tavern-store');
    const { loadNovelLore } = await import('@/db/repositories/novel-lore');
    const { getNovel } = await import('@/db/repositories/novels');
    const { runMigrationCoordinator } = await import('@/db/migration-coordinator');
    const { stripNovelBodyForPersistence } = await import('./tavern-store-persistence');
    const book = stripNovelBodyForPersistence(novel({ id: 'retry-book' }));
    aggregateState.rows = [book];
    const archiveEntry: NovelLoreEntry = { id: 'kept', type: 'lore', name: '旧港', aliases: [], content: '潮汐', enabled: true, updatedAt: 'now' };
    vi.mocked(runMigrationCoordinator).mockResolvedValue({ status: 'validated' });
    vi.mocked(getNovel).mockResolvedValue({ id: book.id, updatedAt: book.updatedAt, jsonExtra: '{"loreStorage":"tables"}' } as NonNullable<Awaited<ReturnType<typeof getNovel>>>);
    vi.mocked(loadNovelLore).mockRejectedValueOnce(new Error('读取知识库分片失败')).mockResolvedValueOnce({ loreEntries: [archiveEntry], loreMaps: [] });
    useTavernStore.setState({ novels: [book], hydrateRecentNovelChapters: vi.fn(async () => undefined) });
    await expect(useTavernStore.getState().retryDatabaseMigration()).rejects.toThrow('读取知识库分片失败');
    expect(useTavernStore.getState().databaseMode).toBe('migration-failed');
    expect(useTavernStore.getState().novels[0]).toBe(book);
    await useTavernStore.getState().retryDatabaseMigration();
    expect(useTavernStore.getState().databaseMode).toBe('sqlite');
    expect(useTavernStore.getState().novels[0].loreEntries[0].id).toBe('kept');
  });

  it('restores stripped caches from tables and treats a confirmed empty archive as a deletion', async () => {
    const { useTavernStore } = await import('./tavern-store');
    const { stripNovelBodyForPersistence } = await import('./tavern-store-persistence');
    const { loadNovelLore } = await import('@/db/repositories/novel-lore');
    const { getNovel } = await import('@/db/repositories/novels');
    const { runMigrationCoordinator } = await import('@/db/migration-coordinator');
    const entry: NovelLoreEntry = { id: 'e', type: 'lore', name: '旧约', aliases: [], content: '旧约', updatedAt: 'now', enabled: true };
    const full = novel({ updatedAt: '2026-11-22', loreEntries: [entry] });
    aggregateState.rows = [full];
    const stripped = stripNovelBodyForPersistence(full);
    expect(stripped).not.toHaveProperty('loreEntries');
    expect(stripped).not.toHaveProperty('loreMaps');
    expect(stripNovelBodyForPersistence(full, false).loreEntries).toEqual([entry]);
    vi.mocked(runMigrationCoordinator).mockResolvedValue({ status: 'validated' });
    vi.mocked(getNovel).mockResolvedValue({ id: full.id, updatedAt: '2026-11-20', jsonExtra: '{"loreStorage":"tables"}' } as NonNullable<Awaited<ReturnType<typeof getNovel>>>);
    vi.mocked(loadNovelLore).mockResolvedValue({ loreEntries: [entry], loreMaps: [] });
    useTavernStore.setState({ novels: [stripped], hydrateRecentNovelChapters: vi.fn(async () => undefined) });
    await useTavernStore.getState().retryDatabaseMigration();
    expect(useTavernStore.getState().novels[0].loreEntries[0].id).toBe('e');
    vi.mocked(loadNovelLore).mockResolvedValue({ loreEntries: [], loreMaps: [] });
    useTavernStore.setState({ novels: [{ ...full, updatedAt: '2026-11-19' }] });
    await useTavernStore.getState().retryDatabaseMigration();
    expect(useTavernStore.getState().novels[0].loreEntries).toEqual([]);
  });

  it('preserves a long dossier and its summary through updates without reviving unrelated stale entries', async () => {
    const { useTavernStore } = await import('./tavern-store');
    const { buildLoreSummarySourceHash, getLorePromptContent } = await import('@/utils/novel-lore');
    const archive: NovelLoreEntry = { id: 'archive', type: 'faction', name: '栖云野', aliases: [], content: '宗门完整档案。'.repeat(100), enabled: true, updatedAt: '2026-11-19' };
    archive.aiSummary = { text: '栖云野是一座中等宗门。', sourceHash: buildLoreSummarySourceHash(archive) };
    const stale: NovelLoreEntry = { id: 'stale', type: 'lore', name: '旧王朝', aliases: [], content: '旧的历史', enabled: true, stale: true, updatedAt: '2026-11-19' };
    const book = novel({ loreEntries: [archive, stale] });
    useTavernStore.setState({ novels: [book] });
    useTavernStore.getState().updateNovelLoreEntries(book.id, [{ ...archive, enabled: false }, stale]);
    let saved = useTavernStore.getState().novels[0];
    expect(saved.loreEntries[0].content).toBe(archive.content);
    expect(saved.loreEntries[0].aiSummary).toEqual(archive.aiSummary);
    expect(saved.loreEntries[1].stale).toBe(true);
    useTavernStore.getState().updateNovel(book.id, { loreEntries: [{ ...archive, content: archive.content + '新规矩' }, stale] });
    saved = useTavernStore.getState().novels[0];
    expect(saved.loreEntries[0].aiSummary).toEqual(archive.aiSummary);
    expect(getLorePromptContent(saved.loreEntries[0])).toBe(saved.loreEntries[0].content.slice(0, 200));
    expect(saved.loreEntries[1].stale).toBe(true);

    useTavernStore.getState().updateNovel(book.id, {
      loreCollections: [{ id: 'custom', name: '自定义', description: '', defaultType: 'lore' }],
      hiddenLoreCollectionIds: ['atlas-world', 'atlas-custom', 'unknown'],
      loreMaps: [{ id: 'map', target: { kind: 'entry', id: archive.id }, scale: 'region', uri: 'asset://map', prompt: '地图', sourceHash: 'hash', model: 'local', updatedAt: '2026-11-19' }],
    });
    saved = useTavernStore.getState().novels[0];
    expect(saved.loreCollections).toEqual([{ id: 'custom', name: '自定义', description: '', defaultType: 'lore' }]);
    expect(saved.hiddenLoreCollectionIds).toEqual(['atlas-world', 'atlas-custom']);
    expect(saved.loreMaps?.[0]?.id).toBe('map');
    useTavernStore.getState().updateNovelLoreEntries(book.id, [stale]);
    expect(useTavernStore.getState().novels[0].loreMaps).toEqual([]);
  });
});
