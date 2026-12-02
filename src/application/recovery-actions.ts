import {
DEFAULT_CHARACTER_CARD_APPEARANCE_ID
} from '@/constants/character-card-appearances';
import { NOVEL_MESSAGE_PAGE_SIZE } from '@/constants/novel-chat';
import {
clampBubbleOpacity,
clampContextLength
} from '@/constants/session-config';
import { waitForNovelCommands } from '@/application/novel-command';
import { reopenNovelOperations } from '@/services/novel-coordinator';
import { getAppDatabase } from '@/db/database';
import { runMigrationCoordinator } from '@/db/migration-coordinator';
import { acknowledgeNovelImport,importNovelSnapshot,readPendingNovelImports } from '@/db/novel-import-repository';
import {
loadAllNovelChapterMetadata,
loadNovelConversationForPrompt,
loadNovelMemoryState
} from '@/db/novel-read-repository';
import { listNovelAggregates } from '@/db/novel-repository';
import { readConversationState,readSlotBook } from '@/db/novel-session-repository';
import {
persistNovelMetadata
} from '@/db/novel-write-repository';
import { loadNovelLore } from '@/db/repositories/novel-lore';
import { loadNovelStateDocuments } from '@/db/repositories/novel-state-documents';
import { readNovelWorkspaceDocuments } from '@/db/repositories/novel-workspace-documents';
import { getNovel } from '@/db/repositories/novels';
import { listActiveStoryFacts } from '@/db/repositories/story-facts';
import { runDatabaseWrite } from '@/db/transaction';
import { defaultNovelPromptDefaults,hydratedLoreArrays,normalizeNovel,retireObsoleteGenerationJob } from '@/store/novel-normalization';
import {
replaceNovelBiographyCollections
} from '@/services/character-biography-storage';
import {
waitForNovelPersistence
} from '@/services/novel-persistence-gate';
import { scanNovelRecovery } from '@/services/novel-recovery';
import durableStateStorage from '@/services/novel-workspace-storage';
import { loadWorkspace,migrateWorkspaceSnapshot } from '@/services/web-novel-repository';
import {
createEmptyNovelConversation,
retiredActiveWorldId
} from '@/domain/persistence/novel-persistence';
import type { PersistedTavernState,TavernActions,TavernStore } from '@/store/tavern-types';
import type {
Novel,
NovelStoryAnalysis
} from '@/types/tavern';
import { copyNovelBackup } from '@/utils/novel-backup-copy';
import { normalizeChapterPlanning } from '@/utils/novel-chapter-planning';
import {
DEFAULT_CHAT_BACKGROUND_OPACITY,
persistGeneratedImage
} from '@/utils/novel-images';
import { ensureNovelLoreCollections,ensureNovelLoreEntries,normalizeHiddenLoreCollectionIds } from '@/utils/novel-lore';
import { normalizeNovelMaps } from '@/utils/novel-maps';
import {
EMPTY_PLAYER_PROFILE_FIELDS
} from '@/utils/novel-player';
import {
ensureNovelSlotBook
} from '@/utils/novel-slots';
import {
normalizeNovelConversation,
} from '@/utils/session-config';
import { Platform } from 'react-native';

type Context = { get: () => TavernStore; set: import('zustand').StoreApi<TavernStore>['setState'] } & Pick<typeof import('@/store/tavern-store'), 'nowIso' | 'legacyWorkspaceFormat' | 'buildCompleteNovelBackup' | 'publishDurablePatch' | 'chooseDurableConversationMeta' | 'assertSessionStorageReady'>;
export function createRecoveryActions(context: Context): Pick<TavernActions, 'buildNovelBackup' | 'importSessionBundle' | 'retryDatabaseMigration'> {
  const { get, set, nowIso, legacyWorkspaceFormat, buildCompleteNovelBackup, publishDurablePatch, chooseDurableConversationMeta, assertSessionStorageReady } = context;
  return {
buildNovelBackup: (novelId) => buildCompleteNovelBackup(novelId),
importSessionBundle: async (sourceBundle) => {
        assertSessionStorageReady();
        const state = get();
        const bundle = copyNovelBackup(sourceBundle, state.novels.some((item) => item.id === sourceBundle.sessionId));
        reopenNovelOperations(bundle.sessionId);
          const timestamp = new Date().toISOString();
          const configFields = {
            ...bundle.config,
            contextLength: clampContextLength(bundle.config.contextLength),
            mainPrompt: bundle.config.mainPrompt ?? '',
            prefix: bundle.config.prefix ?? '',
            suffix: bundle.config.suffix ?? '',
            worldbookEntries: Array.isArray(bundle.config.worldbookEntries)
              ? bundle.config.worldbookEntries
              : [],
            boundGlobalWorldbookIds: Array.isArray(bundle.config.boundGlobalWorldbookIds)
              ? bundle.config.boundGlobalWorldbookIds
              : undefined,
            backgroundEnabled: bundle.config.backgroundEnabled ?? true,
            bubbleOpacity: clampBubbleOpacity(bundle.config.bubbleOpacity ?? 1),
            memory: bundle.config.memory ?? '',
          };

          const existingNovel = state.novels.find((item) => item.id === bundle.sessionId);
          const title =
            bundle.novel?.name?.trim() || existingNovel?.name || bundle.title?.trim() || '导入的小说';
          const promptDefaults = state.novelPromptDefaults ?? defaultNovelPromptDefaults;
          const emptyNovel = normalizeNovel(
            {
              id: bundle.sessionId,
              name: title,
              shortIntro: '',
              detailedIntro: '',
              systemPrompt: promptDefaults.systemPrompt,
              writingStyle: '',
              shortTermMemoryPrompt: promptDefaults.shortTermMemoryPrompt,
              midTermMemoryPrompt: promptDefaults.midTermMemoryPrompt,
              longTermMemoryPrompt: promptDefaults.longTermMemoryPrompt,
              playerName: '',
              playerPersona: '',
              playerMotive: '',
              ...EMPTY_PLAYER_PROFILE_FIELDS,
              worldName: '',
              worldEra: '',
              worldConflict: '',
              worldTone: '',
              mainPlot: '',
              initialStoryState: '',
              gameRules: '',
              statusBar: '',
              autoSuggestRoutes: false,
              relationGraphEnabled: false,
              characterCardAppearanceId: DEFAULT_CHARACTER_CARD_APPEARANCE_ID,
              cast: [],
              characterDossiers: [],
              loreEntries: [],
              relationGraphs: [],
              openingMessage: '',
              defaultModelId: '',
              chatBackgroundOpacity: DEFAULT_CHAT_BACKGROUND_OPACITY,
              isDraft: false,
              createStep: 1,
              createdAt: timestamp,
              updatedAt: timestamp,
            },
          );
          const importedNovel = bundle.novel
            ? normalizeNovel(
                {
                  ...emptyNovel,
                  ...bundle.novel,
                  id: bundle.sessionId,
                  name: title,
                  createdAt: bundle.novel.createdAt || emptyNovel.createdAt,
                  updatedAt: timestamp,
                },
              )
            : existingNovel ?? emptyNovel;
          const importedMessages = bundle.messages.map((message) => ({
            ...message,
            characterId: bundle.sessionId,
          }));
          const importedMeta = normalizeNovelConversation({
            ...(state.novelConversationMeta[bundle.sessionId] ??
              createEmptyNovelConversation(bundle.sessionId, title, timestamp)),
            ...configFields,
            longTermMemory: bundle.config.longTermMemory ?? '',
            midTermMemories: Array.isArray(bundle.config.midTermMemories)
              ? bundle.config.midTermMemories
              : [],
            shortTermMemories: Array.isArray(bundle.config.shortTermMemories)
              ? bundle.config.shortTermMemories
              : [],
            title,
            lastMessageAt: timestamp,
            updatedAt: timestamp,
          });

        const activeWorldId = 'legacy';
        const worlds = { ...(bundle.worldSessions ?? {}) };
        const historicalActiveWorldId = worlds.legacy ? undefined : retiredActiveWorldId(importedNovel);
        if (historicalActiveWorldId && !worlds[historicalActiveWorldId]) {
          worlds[historicalActiveWorldId] = { messages: importedMessages, meta: importedMeta };
        }
        if (!worlds[activeWorldId]) {
          worlds[activeWorldId] = historicalActiveWorldId
            ? { messages: [], meta: createEmptyNovelConversation(importedNovel.id, title, timestamp) }
            : { messages: importedMessages, meta: importedMeta };
        }
        for (const [worldId, world] of Object.entries(worlds)) {
          world.meta = normalizeNovelConversation({ ...world.meta, novelId: importedNovel.id,
            id: `${importedNovel.id}-conversation`, updatedAt: timestamp,
            activeRequestId: undefined, requestStatus: 'idle', agentStage: undefined, isSuggestingRoutes: false });
          world.messages = world.messages.map((message) => ({ ...message, characterId: importedNovel.id, worldId }));
          world.slotBook ??= ensureNovelSlotBook({ messages: world.messages, meta: world.meta, novelName: title });
        }
        if (Platform.OS !== 'web') {
          await (async () => {
            const db = await getAppDatabase();
            await runDatabaseWrite(db, (tx) =>
              importNovelSnapshot(tx, importedNovel, worlds, bundle.characterBiographies));
          })();
        } else {
          // New namespace: an interrupted import cannot corrupt an existing book.
          await replaceNovelBiographyCollections(importedNovel.id, bundle.characterBiographies);
        }
        const current = get();
        const active = worlds[activeWorldId];
        const slots = { ...current.novelSlotBooks };
        const cachedWorlds = { ...current.novelWorldSessions };
        for (const [worldId, world] of Object.entries(worlds)) {
          const key = worldId === 'legacy' ? importedNovel.id : `${importedNovel.id}::${worldId}`;
          slots[key] = world.slotBook!;
          if (worldId !== 'legacy') cachedWorlds[key] = { messages: world.messages, meta: world.meta };
        }
        await publishDurablePatch({
          novels: [importedNovel, ...current.novels],
          novelConversations: { ...current.novelConversations, [importedNovel.id]: active.messages },
          novelConversationMeta: { ...current.novelConversationMeta, [importedNovel.id]: active.meta },
          novelSlotBooks: slots, novelWorldSessions: cachedWorlds,
        });
        await waitForNovelPersistence();
        if (Platform.OS !== 'web') await runDatabaseWrite(await getAppDatabase(), (tx) => acknowledgeNovelImport(tx, importedNovel.id));
      },
retryDatabaseMigration: async () => {
        await waitForNovelCommands();
        if (get().novelPersistenceError) throw new Error('请先重试未保存的修改，再重新加载作品。');
        set({ databaseMode: 'migrating', migrationError: '' });
        try {
          const result = await runMigrationCoordinator();
          set({ migrationError: result.errorMessage ?? '' });
          if (result.status === 'web-fallback') {
            const raw = await durableStateStorage.getItem('tavern-mobile-store-v1');
            if (raw) {
              const saved = JSON.parse(raw) as { state?: Partial<PersistedTavernState> };
              const legacy = legacyWorkspaceFormat.merge!(saved.state, get());
              await migrateWorkspaceSnapshot(legacy);
            }
            const workspace = await loadWorkspace();
            const novels = workspace.novels.map((value) => {
              const novel = normalizeNovel(value);
              if (!novel.novelGenerationJobs?.some((job) => job.status === 'running')) return novel;
              return { ...novel, novelGenerationJobs: novel.novelGenerationJobs.map((job) => job.status === 'running'
                ? { ...job, status: 'paused' as const, lastError: '应用重启导致任务暂停，可继续剩余分段', updatedAt: nowIso() } : job) };
            });
            set({ ...workspace, novels, databaseMode: 'web-fallback' });
          } else {
            const restoreDb = await getAppDatabase();
            const aggregates = await listNovelAggregates(restoreDb);
            const books = aggregates.map((novel) => normalizeNovel(novel as unknown as Novel));
            const documents = await Promise.all(aggregates.map((novel) => readNovelWorkspaceDocuments(restoreDb, novel.id)));
            const workspaceDocuments = {
              novelInspirationChats: Object.fromEntries(documents.flat().filter((row) => row.kind === 'inspiration').map((row) => [row.scopeId, row.content])),
              novelWorldSessions: Object.fromEntries(documents.flat().filter((row) => row.kind === 'world').map((row) => [row.scopeId, row.content])),
            };
            const legacyFacts = new Map(documents.flat().filter((row) => row.kind === 'legacy-facts').map((row) => [row.scopeId, row.content as NonNullable<Novel['novelStoryFacts']>]));
            const pendingImports = await readPendingNovelImports(restoreDb);
            books.push(...pendingImports.filter((novel) => !books.some((item) => item.id === novel.id)).map((novel) => normalizeNovel(novel)));
            async function restoreNovel(novel: Novel) {
              const [metadata, factDb, messages, memoryState] = await Promise.all([
                loadAllNovelChapterMetadata(novel.id),
                getAppDatabase(),
                loadNovelConversationForPrompt(novel.id, NOVEL_MESSAGE_PAGE_SIZE, 'legacy'),
                loadNovelMemoryState(novel.id, 'legacy'),
              ]);
              const [facts, databaseNovel, stateDocuments, durableMeta, slotBook] = await Promise.all([
                listActiveStoryFacts(factDb, novel.id, { limit: 1000 }),
                getNovel(factDb, novel.id),
                loadNovelStateDocuments(factDb, novel.id),
                readConversationState(factDb, novel.id, 'legacy'),
                readSlotBook(factDb, novel.id, 'legacy'),
              ]);
              const durableLore = await loadNovelLore(factDb, novel.id);
              let databaseStoryAnalysis: NovelStoryAnalysis | undefined;
              if (databaseNovel?.storyAnalysisJson) {
                try {
                  databaseStoryAnalysis = JSON.parse(databaseNovel.storyAnalysisJson);
                } catch {
                  throw new Error(`作品 ${novel.id} 的故事分析已损坏。`);
                }
              }
              let recoveredQuickTravel = novel.quickTravel;
              let recoveredLoreEntries = novel.loreEntries;
              let recoveredLoreCollections = novel.loreCollections;
              let recoveredHiddenLoreCollectionIds = novel.hiddenLoreCollectionIds;
              let recoveredLoreMaps = novel.loreMaps;
              const storedNovel = JSON.parse(databaseNovel?.jsonExtra || '{}') as Partial<Novel> & { loreStorage?: string };
              const { nativeLoreInDatabase: cacheIsStripped, ...cachedFields } = novel as Novel & { nativeLoreInDatabase?: boolean };
              const dbIsNewer = !!databaseNovel && Date.parse(databaseNovel.updatedAt) >= Date.parse(novel.updatedAt);
              const readTables = true;
              const useEntryTable = readTables && (storedNovel.loreStorage === 'tables' || storedNovel.loreStorage === 'entries');
              const useMapTable = readTables && (storedNovel.loreStorage === 'tables' || storedNovel.loreStorage === 'maps');
              if (cacheIsStripped && !databaseNovel) throw new Error('知识库索引缺少作品记录：' + novel.id);
              if (useEntryTable) recoveredLoreEntries = ensureNovelLoreEntries(durableLore);
              else if (readTables && Array.isArray(storedNovel.loreEntries)) recoveredLoreEntries = ensureNovelLoreEntries(storedNovel);
              if (useMapTable) recoveredLoreMaps = normalizeNovelMaps(durableLore.loreMaps);
              else if (readTables && Array.isArray(storedNovel.loreMaps)) recoveredLoreMaps = normalizeNovelMaps(storedNovel.loreMaps);
              if (dbIsNewer) {
                if (storedNovel.quickTravel) recoveredQuickTravel = storedNovel.quickTravel;
                if (Array.isArray(storedNovel.loreCollections)) recoveredLoreCollections = ensureNovelLoreCollections(storedNovel.loreCollections);
                if (Array.isArray(storedNovel.hiddenLoreCollectionIds)) recoveredHiddenLoreCollectionIds = normalizeHiddenLoreCollectionIds(storedNovel.hiddenLoreCollectionIds);
              }
              let wroteImage = false;
              if (Platform.OS !== 'web' && recoveredLoreMaps?.some(map => map.uri.startsWith('data:image/'))) {
                const maps = [];
                for (const map of recoveredLoreMaps) {
                  if (map.uri.startsWith('data:image/')) {
                    maps.push({ ...map, uri: await persistGeneratedImage({ uri: map.uri }, 'map') });
                    wroteImage = true;
                  } else maps.push(map);
                }
                recoveredLoreMaps = maps;
              }
              const databaseCanonRevision = Number(databaseNovel?.canonRevision ?? 0);
              const storyAnalysis =
                databaseStoryAnalysis && databaseCanonRevision >= (novel.canonRevision ?? 0)
                  ? databaseStoryAnalysis
                  : novel.novelStoryAnalysis;
              const restored = {
                ...cachedFields,
                ...stateDocuments,
                quickTravel: recoveredQuickTravel,
                loreEntries: recoveredLoreEntries,
                loreCollections: recoveredLoreCollections,
                hiddenLoreCollectionIds: recoveredHiddenLoreCollectionIds,
                loreMaps: recoveredLoreMaps,
                canonRevision: databaseCanonRevision,
                novelGenerationJobs: (stateDocuments.novelGenerationJobs ?? []).map(retireObsoleteGenerationJob).map((job) =>
                  job.status === 'running'
                    ? { ...job, status: 'paused' as const, lastError: '应用重启导致任务暂停，可继续剩余分段', updatedAt: nowIso() }
                    : job,
                ),
                novelStoryAnalysis: storyAnalysis,
                novelStoryFacts: facts.map((fact) => ({
                  id: fact.id,
                  factType: fact.factType,
                  subjectId: fact.subjectId,
                  contentJson: fact.contentJson,
                  sourceEventId: fact.sourceEventId,
                  stateVersion: fact.stateVersion,
                  confidence: fact.confidence,
                  locked: fact.locked === 1,
                  stale: fact.stale === 1,
                })),
                chapters: metadata.map((chapter) => ({
                  id: chapter.id,
                  index: chapter.chapterIndex,
                  title: chapter.title,
                  summary: (() => {
                    try {
                      const parsed = JSON.parse(chapter.jsonExtra) as { summary?: unknown };
                      return typeof parsed.summary === 'string' ? parsed.summary : '';
                    } catch {
                      return '';
                    }
                  })(),
                  goal: (() => {
                    try {
                      const parsed = JSON.parse(chapter.jsonExtra) as { goal?: unknown };
                      return typeof parsed.goal === 'string' ? parsed.goal : '';
                    } catch {
                      return '';
                    }
                  })(),
                  content: '',
                  planning: (() => {
                    try {
                      return normalizeChapterPlanning(JSON.parse(chapter.jsonExtra).planning);
                    } catch {
                      return undefined;
                    }
                  })(),
                  targetWords: (() => {
                    try {
                      const value: unknown = JSON.parse(chapter.jsonExtra).targetWords;
                      return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined;
                    } catch {
                      return undefined;
                    }
                  })(),
                  status: chapter.status === 'final' ? ('final' as const) : ('draft' as const),
                  createdAt: chapter.createdAt,
                  updatedAt: chapter.updatedAt,
                })),
              };
              // Migration owns format conversion; only a changed image URI needs a write here.
              if (wroteImage) await persistNovelMetadata(restored, novel);
              const restoredIds = new Set(restored.novelStoryFacts.map((fact) => fact.id));
              restored.novelStoryFacts.push(...(legacyFacts.get(novel.id) ?? []).filter((fact) => !restoredIds.has(fact.id)).map((fact) => ({ ...fact, stale: true })));
              hydratedLoreArrays.add(restored.loreEntries);
              return {
                ...restored,
                hydratedMessages: messages,
                hydratedMemory: memoryState,
                hydratedMeta: durableMeta,
                hydratedSlotBook: slotBook,
              };
            }
            // Limit concurrent native statements and large JSON buffers during cold start.
            const hydratedNovels: Awaited<ReturnType<typeof restoreNovel>>[] = [];
            for (const book of books) hydratedNovels.push(await restoreNovel(book));
            set((state) => ({
              ...workspaceDocuments,
              novels: hydratedNovels.map(({ hydratedMessages: _messages, hydratedMemory: _memory, hydratedMeta: _meta, hydratedSlotBook: _slotBook, ...novel }) => novel),
              novelSlotBooks: Object.fromEntries(hydratedNovels.filter((novel) => novel.hydratedSlotBook).map((novel) => [novel.id, novel.hydratedSlotBook!])),
              novelConversations: Object.fromEntries(
                hydratedNovels.map(({ id, hydratedMessages }) => [
                  id,
                  hydratedMessages,
                ]),
              ),
              novelConversationMeta: Object.fromEntries(
                hydratedNovels.map(({ id, hydratedMemory, hydratedMeta }) => {
                  const current = normalizeNovelConversation(
                    createEmptyNovelConversation(id, books.find((item) => item.id === id)?.name ?? '未命名小说', nowIso()),
                  );
                  return [
                    id,
                    {
                      ...current,
                      ...chooseDurableConversationMeta(current, hydratedMeta),
                      ...hydratedMemory,
                    },
                  ];
                }),
              ),
            }));
            for (const { id } of hydratedNovels) {
              await get().hydrateRecentNovelChapters(id, { limit: 3 });
            }
            const recoverable = await scanNovelRecovery();
            set({ novelRecoveryItems: recoverable });
            // Publish readiness after the complete authoritative workspace is restored.
            set({ databaseMode: 'sqlite' });
            await waitForNovelPersistence();
            for (const restored of pendingImports) await runDatabaseWrite(restoreDb, (tx) => acknowledgeNovelImport(tx, restored.id));
          }
        } catch (error) {
          const migrationError = error instanceof Error ? error.message : String(error);
          set({ databaseMode: 'migration-failed', migrationError });
          throw error;
        }
      }
  };
}
