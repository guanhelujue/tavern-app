import { throwIfAborted } from '@/services/llm/retry';
import { createChaptersActions } from '@/application/chapters-actions';
import { createCharactersActions } from '@/application/characters-actions';
import { createForecastsActions } from '@/application/forecasts-actions';
import { createLibraryActions } from '@/application/library-actions';
import { commitNovelCommand,configureNovelPersistenceReporter } from '@/application/novel-command';
import { createOutlinesActions } from '@/application/outlines-actions';
import { createRecoveryActions } from '@/application/recovery-actions';
import { createReviewActions } from '@/application/review-actions';
import { createSessionsActions } from '@/application/sessions-actions';
import { createSettingsActions } from '@/application/settings-actions';
import { createWritingActions } from '@/application/writing-actions';
import { writeNovelWorkspaceDocument } from '@/db/repositories/novel-workspace-documents';
import { acquireNovelTask,registerNovelRequest } from '@/services/novel-coordinator';
import durableStateStorage from '@/services/novel-workspace-storage';
import { commitWorkspacePatch } from '@/services/web-novel-repository';
import { Platform } from 'react-native';
import { createJSONStorage } from 'zustand/middleware';
import { createPartitionedStore } from './create-partitioned-store';
import { defaultContextSettings,hydratedLoreArrays,initialState,markNovelChapterStateStale,normalizeAppearanceSettings,normalizeContentStyleSettings,normalizeExportSettings,normalizeNovel,normalizeNovelPromptDefaults,stripGenerationSecret,stripImageProviderSecret,stripProviderSecret } from './novel-normalization';
import type { NovelSlotOpResult,PersistedTavernState,TavernActions,TavernState,TavernStore } from './tavern-types';

import {
normalizeImageGenerationSettings
} from '@/constants/image-models';
import { createNovelSaveSlotId,MAX_NOVEL_SAVE_SLOTS } from '@/constants/novel-slots';
import { createEmptyStoryAnalysis } from '@/constants/novel-story-state';
import {
normalizeWritingStyleTemplates,
} from '@/constants/writing-style-templates';
import { getAppDatabase } from '@/db/database';
import { readAllSessionMessages,readConversationState,readSlotBook,replaceSessionMessages,writeConversationState,writeSlotBook } from '@/db/novel-session-repository';
import {
persistNovelChapterChanges,
persistNovelMetadata,
writeNovelMetadataInDatabase
} from '@/db/novel-write-repository';
import { ensureNovelExists } from '@/db/repositories/novels';
import { runDatabaseWrite } from '@/db/transaction';
import {
createCharacterFilingState,
getRecentFilingSourceNames,
refreshCharacterFiling
} from '@/features/character-dossier-v2/character-filing';
import { preserveAuthoredCharacterRuntime,sceneStateFromAnalysis,updateCharacterScope } from '@/features/character-dossier-v2/character-runtime';
import {
loadNovelBiographyCollections
} from '@/services/character-biography-storage';
import { requestCompletionWithUsage } from '@/services/llm';
import {
createNovelPersistenceGate
} from '@/services/novel-persistence-gate';
import {
invalidateNovelPostTurn,
} from '@/services/novel-post-turn-validity';
import {
beginNovelMutation
} from '@/services/novel-request-lifecycle';
import {
type LlmCompletion
} from '@/services/novel-story-state';
import {
defaultGenerationSettings,
ensureActiveProvider,
migrateLegacyApiSettings,
normalizeGenerationSettings,
normalizeProvider
} from '@/store/tavern-store-api-settings';
import {
createEmptyNovelConversation,
migrateRetiredWorldSessions,
stripConversationForPersistence,
stripNovelBodyForPersistence,
stripNovelCharacterBiographiesForPersistence,
stripSlotMessagesForPersistence
} from '@/store/tavern-store-persistence';
import type { CharacterFilingState } from '@/types/character-filing';
import type {
ApiSettings,
Message,
Novel,
NovelChapter,
NovelConversation,
NovelOutline,
NovelOutlineVersion,
NovelSlotBook,
NovelStoryAnalysis
} from '@/types/tavern';
import { buildChatSessionExportBundle,type ChatSessionExportBundle } from '@/utils/chat-session-io';
import {
cloneNovelOutline
} from '@/utils/novel-outline-proposals';
import {
applySlotToWorking,
buildRegressionEchoFromWorking,
ensureNovelSlotBook,
flushActiveSlot,
migrateNovelSlotBooks,
snapshotWorkingToSlot,
} from '@/utils/novel-slots';
import {
normalizeNovelConversation,
} from '@/utils/session-config';
export { getActiveProvider,resolveAgentApiSettings,resolveApiSettings } from './novel-normalization';
export type { AppearanceSettings,ExportSettings,NovelPromptDefaults,NovelSlotOpResult,TavernStore } from './tavern-types';

const gatedAsyncStorage = createNovelPersistenceGate(durableStateStorage);

/** Body-transcript export preferences (P5). */

/** Global defaults applied when creating a new novel (step 3 prompts). */

// 续写 / 结局重写 —— 并发锁 + LLM 注入（postive.md P5）
// ─────────────────────────────────────────────────────────────────────────────

export function acquireNovelWriteLock(novelId: string, owner: string) {
  return acquireNovelTask(novelId, owner);
}

export function releaseNovelWriteLock(_novelId: string, task: NonNullable<ReturnType<typeof acquireNovelTask>>) {
  task.release();
}

export async function loadFinalChapterWindow(novelId: string, window: NovelChapter[]) {
  await Promise.all(window.map((chapter) => useTavernStore.getState().hydrateNovelChapterContent(chapter.id)));
  const source = useTavernStore.getState().novels.find((item) => item.id === novelId);
  if (!source) throw new Error('小说不存在。');
  const chapters = window.map(({ id, index }) => {
    const chapter = source.chapters?.find((item) => item.id === id && item.index === index && item.status === 'final');
    if (!chapter?.content.trim() || (chapter.contentStatus && chapter.contentStatus !== 'loaded')) {
      throw new Error(`第${index}章缺少已加载的定稿正文。`);
    }
    return chapter;
  });
  return { source, chapters };
}

/** 把 store 的 apiSettings 包装成可注入服务的 LlmCompletion（测试可替换为 fake）。 */
export function buildStoreCompletion(apiSettings: ApiSettings, onDelta?: (delta: string) => void, signal?: AbortSignal): LlmCompletion {
  return async (messages, purpose, taskSignal) => {
    const controller = new AbortController();
    const signals = [...new Set([signal, taskSignal].filter((item): item is AbortSignal => !!item))];
    const abort = () => controller.abort();
    for (const item of signals) {
      if (item.aborted) abort();
      else item.addEventListener('abort', abort, { once: true });
    }
    try {
      const result = await requestCompletionWithUsage({ apiSettings, messages, purpose, onDelta, signal: controller.signal });
      throwIfAborted(controller.signal);
      return { content: result.content, modelId: result.model, promptTokens: result.promptTokens,
        completionTokens: result.completionTokens, finishReason: result.finishReason };
    } finally {
      for (const item of signals) item.removeEventListener('abort', abort);
    }
  };
}

export function nowIso(): string {
  return new Date().toISOString();
}

export function makeId(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

export function getNovelOutlineAtScope(novel: Novel, scopeId: string): NovelOutline | undefined {
  return scopeId === 'novel' ? novel.outline : undefined;
}

export function replaceNovelOutlineAtScope(
  novel: Novel,
  scopeId: string,
  outline: NovelOutline | undefined,
): Novel | undefined {
  return scopeId === 'novel' ? { ...novel, outline } : undefined;
}

export function appendNovelOutlineVersion(
  novel: Novel,
  scopeId: string,
  outline: NovelOutline,
  source: NovelOutlineVersion['source'],
  reason?: string,
  proposalId?: string,
): Novel {
  const timestamp = new Date().toISOString();
  const version: NovelOutlineVersion = {
    id: makeId('outline-version'),
    scopeId,
    outline: cloneNovelOutline(outline),
    source,
    ...(reason?.trim() ? { reason: reason.trim() } : {}),
    ...(proposalId ? { proposalId } : {}),
    createdAt: timestamp,
  };
  return {
    ...novel,
    outlineVersions: [...(novel.outlineVersions ?? []), version].slice(-50),
    updatedAt: timestamp,
  };
}

export function filingScope(novel: Novel, worldId?: string | null) {
  void worldId;
  return {
    owner: novel,
    cast: novel.cast,
    worldId: null,
    analysis: novel.novelStoryAnalysis ?? createEmptyStoryAnalysis(0),
    filing: novel.characterFiling ?? createCharacterFilingState(),
  };
}

export function discoverKnownFilingCandidates(novel: Novel, state: CharacterFilingState, worldId?: string | null) {
  const scope = filingScope(novel, worldId);
  return refreshCharacterFiling(state, {
    round: state.round, cast: scope.cast, analysis: scope.analysis,
    sourceCharacterNames: state.round === 0 ? undefined : getRecentFilingSourceNames(state, scope.cast),
  });
}

export function saveAnalyzedCharacterScope(novel: Novel, analysis: NovelStoryAnalysis, worldId: string | null, includeScene = false) {
  const scope = filingScope(novel, worldId);
  const merged = preserveAuthoredCharacterRuntime(analysis, scope.owner.novelStoryAnalysis);
  const sceneState = includeScene ? sceneStateFromAnalysis(merged, scope.cast) : undefined;
  void worldId;
  return updateCharacterScope(novel, { novelStoryAnalysis: merged, ...(sceneState ? { sceneState } : {}) });
}

// Commands explicitly declare durable ownership. Hydration/runtime setState never enters this path.
const metadataCommands = new Set<keyof TavernActions>([
  'createNovel', 'updateNovel', 'updateNovelAppearance', 'saveNovelChapterAudit',
  'addNovelChapter', 'updateNovelChapter', 'deleteNovelChapter', 'confirmNovelChapter',
  'replaceNovelForeshadowings', 'applyNovelStoryImport', 'saveNovelOutlineAtScope', 'clearNovelOutlineAtScope',
  'saveNovelOutlineProposal', 'acceptNovelOutlineProposal', 'rejectNovelOutlineProposal', 'deleteNovelOutlineProposal',
  'deleteNovelOutlineVersion', 'updateNovelContinuationSettings', 'recordNovelContinuationUsage', 'backupNovelChapter',
  'auditNovelChapter', 'generateNovelOutline', 'generateNovelOutlineForPlan', 'syncNovelKnowledgeBase',
  'enrichNovelCharacters', 'updateNovelCharacterSeeds', 'createNovelForecast', 'selectNovelForecastRoute',
  'rewriteNovelNextChapter', 'undoNovelChapterLastRound', 'auditRewriteChapter', 'reviseNovelChapter',
  'upsertNovelGenerationJob', 'generateNovelSupportingCharacters', 'updateNovelCharacterCardAppearanceId',
  'updateNovelCharacterRuntime', 'initializeNovelCharacterFiling', 'recordNovelCharacterFilingTurn',
  'refreshNovelCharacterFiling', 'dismissNovelCharacterCandidate', 'acceptNovelCharacterCandidate',
  'updateNovelCharacterDossiers', 'updateNovelLoreEntries', 'updateNovelLoreCollections', 'updateNovelCastCharacters',
  'inferNovelCharacterRelations', 'deleteNovelKnowledgeCharacter',
]);
const sessionCommands = new Set<keyof TavernActions>([
  'ensureNovelConversation', 'syncActiveNovelSlot', 'clearNovelRegressionEcho', 'cancelNovelMessage',
  'updateNovelInjectionToggles', 'updateNovelMemorySystemToggle', 'updateSessionContextLength', 'updateSessionCustomConfig',
  'appendNovelInspirationMessage',
]);

async function commitChangedWorkspace(before: TavernStore, after: TavernStore, novelId: string, metadata: boolean, chapterCommand = false) {
  if (Platform.OS === 'web') { await commitWorkspacePatch(before, after); return; }
  const novel = after.novels.find((item) => item.id === novelId);
  if (!novel) return;
  if (metadata) {
    const previous = before.novels.find((item) => item.id === novelId);
    if (novel !== previous) {
      if (chapterCommand && novel.chapters !== previous?.chapters) {
        const old = new Map(previous?.chapters?.map((chapter) => [chapter.id, chapter]));
        const changed = (novel.chapters ?? []).filter((chapter) => chapter !== old.get(chapter.id));
        const removed = (previous?.chapters ?? []).filter((chapter) => !novel.chapters?.some((item) => item.id === chapter.id));
        const canon = new Set(changed.filter((chapter) => chapter.status === 'final' || old.get(chapter.id)?.status === 'final').map((chapter) => chapter.id));
        await persistNovelChapterChanges(novel, changed, canon, removed.map((chapter) => chapter.id), previous);
      } else await persistNovelMetadata(novel, previous);
    }
  }
  {
    const meta = after.novelConversationMeta[novelId];
    const book = after.novelSlotBooks[novelId];
    if (after.novelInspirationChats[novelId] !== before.novelInspirationChats[novelId]) {
      await runDatabaseWrite(await getAppDatabase(), async (tx) => {
        await ensureNovelExists(tx, novelId);
        await writeNovelWorkspaceDocument(tx, novelId, 'inspiration', novelId, after.novelInspirationChats[novelId] ?? []);
      });
    }
    if (meta !== before.novelConversationMeta[novelId] || book !== before.novelSlotBooks[novelId]) {
      await runDatabaseWrite(await getAppDatabase(), async (tx) => {
        await ensureNovelExists(tx, novelId);
        if (meta && meta !== before.novelConversationMeta[novelId]) await writeConversationState(tx, novelId, 'legacy', meta);
        if (book && book !== before.novelSlotBooks[novelId]) await writeSlotBook(tx, novelId, 'legacy', book);
      });
    }
  }
}

function bindNovelCommands(state: TavernStore, get: () => TavernStore): TavernStore {
  const result = { ...state };
  for (const name of [...metadataCommands, ...sessionCommands]) {
    const action = state[name] as (...args: unknown[]) => unknown;
    const wrapped = (...args: unknown[]) => {
      const before = get();
      const knownId = name === 'createNovel' ? undefined
        : name === 'updateSessionContextLength' || name === 'updateSessionCustomConfig' ? String(args[1]) : String(args[0]);
      const lease = knownId ? registerNovelRequest(knownId, 'command') : undefined;
      const save = (value: unknown, asynchronous: boolean) => {
        const novelId = knownId ?? String(value);
        const after = get();
        const isMetadata = metadataCommands.has(name);
        const isChapter = ['createNovel', 'addNovelChapter', 'updateNovelChapter', 'deleteNovelChapter'].includes(name);
        const failureKey = `${novelId}:${isChapter ? 'chapter' : isMetadata ? 'meta' : 'session'}`;
        const operation = commitNovelCommand(novelId,
          () => commitChangedWorkspace(before, after, novelId, isMetadata, isChapter),
          () => commitChangedWorkspace(before, get(), novelId, isMetadata, isChapter), lease?.release, failureKey);
        if (asynchronous) return operation.then(() => value);
        // Synchronous edits are optimistic; the global retry notice exposes a failed commit.
        void operation.catch(() => undefined);
        return value;
      };
      try {
        const value = action(...args);
        return value instanceof Promise
          ? value.then((resolved) => save(resolved, true), (error) => { lease?.release(); throw error; })
          : save(value, false);
      } catch (error) { lease?.release(); throw error; }
    };
    Object.assign(result, { [name]: wrapped });
  }
  return result;
}

export const legacyWorkspaceFormat: import('zustand/middleware').PersistOptions<TavernStore, PersistedTavernState> = {
      name: 'tavern-mobile-store-v1',
      version: 2,
      storage: createJSONStorage(() => gatedAsyncStorage),
      partialize: (state): PersistedTavernState => ({
        novelSessionLayout: 'workbench',
        novels: state.novels.map((novel) => {
          if (Platform.OS === 'web') return stripNovelCharacterBiographiesForPersistence(novel);
          const useArchive = state.databaseMode === 'sqlite' || hydratedLoreArrays.has(novel.loreEntries)
            || (novel as Novel & { nativeLoreInDatabase?: boolean }).nativeLoreInDatabase === true;
          return stripNovelBodyForPersistence(novel, useArchive);
        }),
        novelConversations: Platform.OS === 'web' ? state.novelConversations : undefined,
        novelWorldSessions: Platform.OS === 'web' ? state.novelWorldSessions : {},
        novelInspirationChats: state.novelInspirationChats,
        novelConversationMeta: Object.fromEntries(
          Object.entries(state.novelConversationMeta).map(([novelId, meta]) => [
            novelId,
            Platform.OS === 'web' ? { ...meta, activeRequestId: undefined, requestStatus: 'idle' as const, agentStage: undefined, isSuggestingRoutes: false } : stripConversationForPersistence(meta),
          ]),
        ),
        novelSlotBooks: Object.fromEntries(
          Object.entries(state.novelSlotBooks).map(([novelId, book]) => [
            novelId,
            Platform.OS === 'web' ? book : stripSlotMessagesForPersistence(book),
          ]),
        ),
        worldbookEntries: state.legacyWorldbook,
        globalSystemPrompt: state.globalSystemPrompt,
        authorsNote: state.authorsNote,
        jailbreak: state.jailbreak,
        providers: Object.fromEntries(
          Object.values(state.providers).map((provider) => [
            provider.id,
            stripProviderSecret(provider),
          ]),
        ),
        generationSettings: stripGenerationSecret(state.generationSettings),
        imageGenerationSettings: {
          providerId: state.imageGenerationSettings.providerId,
          ...(state.imageGenerationSettings.publicProviderId ? { publicProviderId: state.imageGenerationSettings.publicProviderId } : {}),
          ...(state.imageGenerationSettings.publicModelId ? { publicModelId: state.imageGenerationSettings.publicModelId } : {}),
          ...(state.imageGenerationSettings.privateProviderId ? { privateProviderId: state.imageGenerationSettings.privateProviderId } : {}),
          ...(state.imageGenerationSettings.privateModelId ? { privateModelId: state.imageGenerationSettings.privateModelId } : {}),
          providers: Object.fromEntries(
            Object.values(state.imageGenerationSettings.providers).map((provider) => [
              provider.id,
              stripImageProviderSecret(provider),
            ]),
          ),
        },
        appearanceSettings: state.appearanceSettings,
        exportSettings: state.exportSettings,
        novelPromptDefaults: state.novelPromptDefaults,
        contentStyleSettings: state.contentStyleSettings,
        writingStyleTemplates: state.writingStyleTemplates,
      }),
      merge: (persistedState, currentState) => {
        const saved = persistedState as Partial<PersistedTavernState> | undefined;
        const persisted = saved && saved.novelSessionLayout !== 'workbench'
          ? migrateRetiredWorldSessions(saved, Platform.OS === 'web') : saved;
        const migrated = persisted?.providers
          ? {
              providers: ensureActiveProvider(
                Object.fromEntries(
                  Object.values(persisted.providers).map((provider) => [
                    provider.id,
                    normalizeProvider(provider),
                  ]),
                ),
              ),
              generationSettings: normalizeGenerationSettings({
                ...defaultGenerationSettings,
                ...persisted.generationSettings,
                // Migrate old short defaults that frequently cut off novel replies.
                maxTokens:
                  (persisted.generationSettings?.maxTokens ?? 0) > 0 &&
                  (persisted.generationSettings?.maxTokens ?? 0) <= 2048
                    ? 20000
                    : (persisted.generationSettings?.maxTokens ??
                      defaultGenerationSettings.maxTokens),
              }),
            }
          : persisted?.apiSettings
            ? migrateLegacyApiSettings(persisted.apiSettings)
            : {
                providers: currentState.providers,
                generationSettings: currentState.generationSettings,
              };
        const normalizedNovels = (persisted?.novels ?? currentState.novels).map((novel) => normalizeNovel(novel));
        const normalizedConversationMeta = Object.fromEntries(
          Object.entries(persisted?.novelConversationMeta ?? currentState.novelConversationMeta)
            .map(([id, meta]) => [id, normalizeNovelConversation(meta)]),
        );
        const conversations = Platform.OS === 'web'
          ? persisted?.novelConversations ?? currentState.novelConversations
          : currentState.novelConversations;

        return {
          ...currentState,
          ...persisted,
          providers: migrated.providers,
          generationSettings: normalizeGenerationSettings(migrated.generationSettings),
          imageGenerationSettings: normalizeImageGenerationSettings(
            persisted?.imageGenerationSettings ?? currentState.imageGenerationSettings,
          ),
          appearanceSettings: normalizeAppearanceSettings(
            persisted?.appearanceSettings ?? currentState.appearanceSettings,
          ),
          exportSettings: normalizeExportSettings(
            persisted?.exportSettings ?? currentState.exportSettings,
          ),
          novelPromptDefaults: normalizeNovelPromptDefaults(
            persisted?.novelPromptDefaults ?? currentState.novelPromptDefaults,
          ),
          contentStyleSettings: normalizeContentStyleSettings(
            persisted?.contentStyleSettings ?? currentState.contentStyleSettings,
          ),
          writingStyleTemplates: normalizeWritingStyleTemplates(
            persisted?.writingStyleTemplates ?? currentState.writingStyleTemplates,
          ),
          novels: normalizedNovels,
          // Full conversation history is restored from SQLite in V2-03.
          novelConversations: conversations,
          novelInspirationChats:
            persisted?.novelInspirationChats ?? currentState.novelInspirationChats,
          novelConversationMeta: normalizedConversationMeta,
          novelWorldSessions: Platform.OS === 'web' ? persisted?.novelWorldSessions ?? {} : {},
          novelSlotBooks: migrateNovelSlotBooks({
            novels: normalizedNovels,
            novelConversations: conversations,
            novelConversationMeta: normalizedConversationMeta,
            novelSlotBooks: persisted?.novelSlotBooks ?? currentState.novelSlotBooks,
          }),
          legacyWorldbook:
            persisted?.legacyWorldbook ?? persisted?.worldbookEntries ?? persisted?.worldbook ?? currentState.legacyWorldbook,
          globalSystemPrompt:
            persisted?.globalSystemPrompt ??
            currentState.globalSystemPrompt ??
            defaultContextSettings.globalSystemPrompt,
          authorsNote:
            persisted?.authorsNote ?? currentState.authorsNote ?? defaultContextSettings.authorsNote,
          jailbreak: persisted?.jailbreak ?? currentState.jailbreak ?? defaultContextSettings.jailbreak,
          hasHydrated: false,
        };
      },
      onRehydrateStorage: () => (state, error) => {
        if (error) {
          useTavernStore.setState({ hasHydrated: true, databaseMode: 'migration-failed', migrationError: `配置读取失败：${error instanceof Error ? error.message : String(error)}` });
          return;
        }
        if (state) {
          const secretsTask = state.hydrateProviderSecrets();
          const migrationTask = state.retryDatabaseMigration().catch((error) => {
            console.error('[migration-coordinator]', error);
          });
          void Promise.allSettled([secretsTask, migrationTask]).finally(() => {
            state.setHasHydrated(true);
          });
        }
        // 应用重启后，上一会话遗留的 running 任务必然已中断（JS 进程已死）。
        // 将其标记为 failed，避免 UI 因残留 running 任务永久显示「生成中」而无法再次操作。
        const now = nowIso();
        const novels = state?.novels;
        if (novels) {
          let changed = false;
          const nextNovels = novels.map((novel) => {
            const jobs = novel.novelGenerationJobs ?? [];
            if (!jobs.some((job) => job.status === 'running')) {
              return novel;
            }
            changed = true;
            return {
              ...novel,
              novelGenerationJobs: jobs.map((job) =>
                job.status === 'running'
                  ? {
                      ...job,
                      status: 'paused' as const,
                      lastError: '应用重启导致任务暂停，可继续剩余分段',
                      updatedAt: now,
                    }
                  : job,
              ),
            };
          });
          if (changed) {
            useTavernStore.setState({ novels: nextNovels });
          }
        }
      },
    };

export const useTavernStore = createPartitionedStore<TavernStore, PersistedTavernState>(
    (set, get) => bindNovelCommands({
      ...initialState,
      ...createLibraryActions({ get, set, publishDurablePatch, assertSessionStorageReady }),

      ...createSessionsActions({ get, set, acquireNovelWriteLock, releaseNovelWriteLock, nowIso, chooseDurableConversationMeta, assertSessionStorageReady, completeWorkingMessages, saveWorkingSession, clearDerivedConversationMemory, mutateNovelMessage, mutateNovelSlot }),

      ...createSettingsActions({ get, set,  }),

      // ── Novel continuation workbench (sync CRUD) ────────────────────────────
      ...createChaptersActions({ get, set, acquireNovelWriteLock, releaseNovelWriteLock, nowIso, appendNovelOutlineVersion, saveChapterChanges }),

      ...createOutlinesActions({ get, set, acquireNovelWriteLock, releaseNovelWriteLock, loadFinalChapterWindow, nowIso, makeId, getNovelOutlineAtScope, replaceNovelOutlineAtScope, appendNovelOutlineVersion }),

      ...createWritingActions({ get, set, acquireNovelWriteLock, releaseNovelWriteLock, buildStoreCompletion, nowIso, makeId }),

      // ── Novel continuation workbench (async AI orchestrators) ───────────────
      ...createReviewActions({ get, set, saveChapterChanges, acquireNovelWriteLock, releaseNovelWriteLock, buildStoreCompletion, nowIso, makeId, filingScope, saveAnalyzedCharacterScope, publishDurablePatch, assertSessionStorageReady }),

      ...createCharactersActions({ get, set, acquireNovelWriteLock, releaseNovelWriteLock, buildStoreCompletion, nowIso, makeId, filingScope, discoverKnownFilingCandidates }),

      ...createForecastsActions({ get, set, acquireNovelWriteLock, releaseNovelWriteLock, loadFinalChapterWindow, buildStoreCompletion, nowIso, makeId }),

      ...createRecoveryActions({ get, set, nowIso, legacyWorkspaceFormat, buildCompleteNovelBackup, publishDurablePatch, chooseDurableConversationMeta, assertSessionStorageReady }),

    }, get),
    legacyWorkspaceFormat,
    {
      settings: ['legacyWorldbook', 'globalSystemPrompt', 'authorsNote', 'jailbreak', 'providers', 'generationSettings', 'imageGenerationSettings', 'appearanceSettings', 'exportSettings', 'novelPromptDefaults', 'contentStyleSettings', 'writingStyleTemplates'],
      workspace: ['novels', 'novelConversations', 'novelInspirationChats', 'novelConversationMeta', 'novelSlotBooks', 'novelWorldSessions'],
    },
);

// Explicit changes reserve the conversation before any awaited I/O. Native
// replacements commit messages, memory and checkpoints in a single transaction.

export async function buildCompleteNovelBackup(novelId: string): Promise<ChatSessionExportBundle> {
  assertSessionStorageReady();
  const release = beginNovelMutation(novelId);
  if (!release) throw new Error('正在生成或保存，请完成后再导出备份。');
  try {
    const state = useTavernStore.getState();
    const novel = state.novels.find((item) => item.id === novelId);
    const meta = state.novelConversationMeta[novelId];
    if (!novel || !meta) throw new Error('小说或会话不存在。');
    const activeWorldId = 'legacy';
    const worlds: NonNullable<ChatSessionExportBundle['worldSessions']> = {};
    let completeNovel = novel;
    let biographies: NonNullable<ChatSessionExportBundle['characterBiographies']> = {};
    if (Platform.OS === 'web') {
      const prefix = `${novelId}::`;
      const historicalKeys = new Set([...Object.keys(state.novelWorldSessions), ...Object.keys(state.novelSlotBooks)]);
      for (const key of historicalKeys) {
        if (!key.startsWith(prefix)) continue;
        const session = state.novelWorldSessions[key];
        worlds[key.slice(prefix.length)] = {
          messages: session?.messages ?? [],
          meta: session?.meta ?? createEmptyNovelConversation(novelId, novel.name, novel.createdAt),
          slotBook: state.novelSlotBooks[key],
        };
      }
      worlds[activeWorldId] = {
        messages: state.novelConversations[novelId] ?? [], meta,
        slotBook: state.novelSlotBooks[novel.id],
      };
      const archivedWorlds = Array.isArray(novel.quickTravel?.worlds) ? novel.quickTravel.worlds : [];
      const characterIds = new Set(novel.cast.map((character) => character.id));
      for (const world of archivedWorlds) {
        if (!Array.isArray(world?.cast)) continue;
        for (const character of world.cast) {
          if (character?.id) characterIds.add(character.id);
        }
      }
      biographies = await loadNovelBiographyCollections(novelId, [...characterIds]);
    } else {
      await (async () => {
        const db = await getAppDatabase();
        await runDatabaseWrite(db, async (tx) => {
          const messages = await readAllSessionMessages(tx, novelId);
          const knownWorlds = await tx.getAllAsync<{ worldId: string }>(
            'SELECT world_id AS worldId FROM novel_conversation_state WHERE novel_id = ? UNION SELECT world_id AS worldId FROM novel_slot_books WHERE novel_id = ? UNION SELECT world_id AS worldId FROM memories WHERE novel_id = ? AND stale = 0',
            novelId, novelId, novelId,
          );
          const worldIds = new Set([activeWorldId, ...messages.map((message) => message.worldId ?? 'legacy'), ...knownWorlds.map((row) => row.worldId)]);
          for (const worldId of worldIds) {
            const storedMeta = await readConversationState(tx, novelId, worldId);
            const worldMeta = worldId === activeWorldId ? meta
              : storedMeta ?? createEmptyNovelConversation(novelId, novel.name, nowIso());
            const aggregates = await tx.getAllAsync<{ type: string; content: string }>(
              "SELECT memory_type AS type, content FROM memories WHERE novel_id = ? AND world_id = ? AND stale = 0 ORDER BY memory_type",
              novelId, worldId,
            );
            const indexed = (prefix: string) => aggregates.filter((row) => row.type.startsWith(prefix))
              .sort((a, b) => Number(a.type.split('_').at(-1)) - Number(b.type.split('_').at(-1)))
              .map((row) => row.content);
            worlds[worldId] = {
              messages: messages.filter((message) => (message.worldId ?? 'legacy') === worldId),
              meta: { ...worldMeta,
                longTermMemory: aggregates.find((row) => row.type === 'long_term')?.content ?? '',
                midTermMemories: indexed('mid_term_'), shortTermMemories: indexed('short_term_') },
              slotBook: await readSlotBook(tx, novelId, worldId) ?? undefined,
            };
          }
          const chapters = await tx.getAllAsync<{
            id: string; index: number; title: string; content: string; status: string;
            createdAt: string; updatedAt: string; metadata: string;
          }>('SELECT id, chapter_index AS "index", title, content, status, created_at AS createdAt, updated_at AS updatedAt, json_extra AS metadata FROM chapters WHERE novel_id = ? ORDER BY chapter_index', novelId);
          completeNovel = { ...novel, chapters: chapters.map(({ metadata, status, ...chapter }) => ({
            ...JSON.parse(metadata || '{}'), ...chapter, status: status === 'final' ? 'final' as const : 'draft' as const,
            contentStatus: 'loaded' as const,
          })) };
          const rows = await tx.getAllAsync<import('@/types/tavern').NovelCharacterBiography & { characterId: string }>(
            'SELECT id, character_id AS characterId, title, request, content, created_at AS createdAt, updated_at AS updatedAt FROM character_biographies WHERE novel_id = ? ORDER BY sort_order',
            novelId,
          );
          for (const { characterId, ...entry } of rows) (biographies[characterId] ??= []).push(entry);
        });
      })();
    }
    for (const [worldId, world] of Object.entries(worlds)) {
      const book = world.slotBook ?? ensureNovelSlotBook({ messages: world.messages, meta: world.meta, novelName: novel.name });
      world.slotBook = worldId === activeWorldId ? flushActiveSlot(book, world.messages, world.meta) : book;
      world.messages = world.messages.map((message) => ({ ...message, worldId }));
    }
    return buildChatSessionExportBundle({
      kind: 'novel', sessionId: novelId, title: novel.name, novel: completeNovel,
      config: worlds[activeWorldId].meta, messages: worlds[activeWorldId].messages,
      worldSessions: worlds, characterBiographies: biographies,
    });
  } finally { release(); }
}

/** Reserve the book, save all bodies atomically, then expose the saved version. */
export async function saveChapterChanges(novelId: string, build: (novel: Novel) => NovelChapter[], mutationAlreadyOwned = false) {
  assertSessionStorageReady();
  const release = mutationAlreadyOwned ? () => {} : beginNovelMutation(novelId);
  if (!release) throw new Error('当前作品正在保存或生成，请稍后重试。');
  try {
    const state = useTavernStore.getState();
    const novel = state.novels.find((item) => item.id === novelId);
    if (!novel) throw new Error('作品不存在。');
    if (novel.novelGenerationJobs?.some((job) => job.status === 'running')) throw new Error('当前作品正在生成，请稍后重试。');
    const chapters = build(novel);
    if (!chapters.length) return;
    const byId = new Map(chapters.map((chapter) => [chapter.id, chapter]));
    const updatedAt = nowIso();
    const previousFinals = new Set(novel.chapters?.filter((chapter) => chapter.status === 'final').map((chapter) => chapter.id));
    const changedCanon = chapters.filter((chapter) => chapter.status === 'final' || previousFinals.has(chapter.id));
    const firstChangedCanon = Math.min(...changedCanon.map((chapter) => chapter.index));
    const applyChanges = (current: Novel) => {
      const updated = {
        ...current,
        chapters: [
          ...(current.chapters ?? []).map((chapter) => byId.get(chapter.id) ?? chapter),
          ...chapters.filter((chapter) => !current.chapters?.some((item) => item.id === chapter.id)),
        ],
        updatedAt,
      };
      return changedCanon.length ? markNovelChapterStateStale(updated, firstChangedCanon) : updated;
    };
    await persistNovelChapterChanges(applyChanges(novel), chapters, new Set(changedCanon.map((chapter) => chapter.id)), [], novel);
    const latest = useTavernStore.getState();
    const meta = latest.novelConversationMeta[novelId];
    await publishDurablePatch({
      novels: latest.novels.map((item) => item.id === novelId ? applyChanges(item) : item),
      ...(changedCanon.length && meta ? { novelConversationMeta: { ...latest.novelConversationMeta, [novelId]: { ...meta, memoryStale: true } } } : {}),
    }, applyChanges);
  } finally { release(); }
}

let webPublicationQueue: Promise<void> = Promise.resolve();
export async function publishDurablePatch(patch: Partial<TavernState>, rebaseSavedNovel?: (current: Novel) => Novel) {
  if (Platform.OS !== 'web') {
    useTavernStore.setState(patch);
    return;
  }
  const base = useTavernStore.getState();
  // Publish only changed entities, so simultaneous saves in different books
  // cannot replace each other's maps with an older copy.
  const rebase = (): Partial<TavernState> => {
    const latest = useTavernStore.getState();
    const rebased = { ...patch };
    for (const key of ['novelConversations', 'novelConversationMeta', 'novelSlotBooks', 'novelWorldSessions', 'novelConversationRevisions'] as const) {
      const values = patch[key];
      if (!values) continue;
      const changed = Object.fromEntries(Object.entries(values).filter(([id, value]) => value !== base[key][id]));
      const retained = Object.fromEntries(Object.entries(latest[key]).filter(([id]) => !(id in base[key]) || id in values));
      Object.assign(rebased, { [key]: { ...retained, ...changed } });
    }
    if (patch.novels) {
      const changed = new Map(patch.novels.filter((novel) => base.novels.find((item) => item.id === novel.id) !== novel).map((novel) => [novel.id, novel]));
      rebased.novels = [
        ...[...changed.values()].filter((novel) => !latest.novels.some((item) => item.id === novel.id)),
        ...latest.novels.filter((novel) => !base.novels.some((item) => item.id === novel.id) || patch.novels!.some((item) => item.id === novel.id)).map((novel) => changed.has(novel.id) ? (rebaseSavedNovel?.(novel) ?? changed.get(novel.id)!) : novel),
      ];
    }
    return rebased;
  };
  const operation = webPublicationQueue.catch(() => undefined).then(async () => {
    const previous = useTavernStore.getState();
    const candidate = { ...previous, ...rebase() };
    await commitWorkspacePatch(previous, candidate);
    useTavernStore.setState(rebase());
  });
  webPublicationQueue = operation;
  return operation;
}

export function chooseDurableConversationMeta(current: NovelConversation, stored: NovelConversation | null) {
  if (!stored) return current;
  const currentTime = Date.parse(current.updatedAt);
  const storedTime = Date.parse(stored.updatedAt);
  return !Number.isFinite(currentTime) || (Number.isFinite(storedTime) && storedTime >= currentTime)
    ? stored : { ...current, memory: stored.memory };
}

export function assertSessionStorageReady() {
  if (Platform.OS !== 'web' && useTavernStore.getState().databaseMode !== 'sqlite') {
    throw new Error('数据库尚未就绪，请等待加载完成后重试。');
  }
}

export async function completeWorkingMessages(novelId: string) {
  if (Platform.OS === 'web') return useTavernStore.getState().novelConversations[novelId] ?? [];
  return readAllSessionMessages(await getAppDatabase(), novelId, 'legacy');
}

export async function saveWorkingSession(
  novel: Novel,
  messages: Message[],
  meta: NovelConversation,
  book?: NovelSlotBook,
  worldChapter?: number,
) {
  const worldId = 'legacy';
  // Legacy world chapter metadata is intentionally not updated by the unified
  // workbench. Keep the old archive intact for export only.
  const restoredNovel = novel;
  if (Platform.OS !== 'web') {
    await (async () => {
      const db = await getAppDatabase();
      await runDatabaseWrite(db, async (tx) => {
        await ensureNovelExists(tx, novel.id);
        await replaceSessionMessages(tx, novel.id, worldId, messages);
        await writeConversationState(tx, novel.id, worldId, meta);
        if (restoredNovel !== novel) await writeNovelMetadataInDatabase(tx, restoredNovel);
        if (book) await writeSlotBook(tx, novel.id, worldId, book);
      });
    })();
  }
  const current = useTavernStore.getState();
  await publishDurablePatch({
    ...(restoredNovel !== novel ? { novels: current.novels.map((item) => item.id === novel.id ? restoredNovel : item) } : {}),
    novelConversations: { ...current.novelConversations, [novel.id]: messages },
    novelConversationMeta: { ...current.novelConversationMeta, [novel.id]: meta },
    novelConversationRevisions: {
      ...current.novelConversationRevisions,
      [novel.id]: (current.novelConversationRevisions[novel.id] ?? 0) + 1,
    },
    ...(book ? { novelSlotBooks: { ...current.novelSlotBooks, [novel.id]: book } } : {}),
  });
}

export function clearDerivedConversationMemory(meta: NovelConversation): NovelConversation {
  return {
    ...meta, longTermMemory: '', midTermMemories: [], shortTermMemories: [],
    agentSummary: undefined, lastShortTermMemoryMessageId: undefined,
    lastAgentSummaryMessageId: undefined, lastAgentSummarySnapshot: undefined,
    lastExperienceDraftMessageId: undefined, lastExperienceDraftSnapshot: undefined,
    lastExperienceDraftRecentIdsSnapshot: undefined, recentSceneDossierIds: [],
    suggestedRoutes: [], regressionEcho: undefined, memoryStale: true,
    updatedAt: nowIso(),
  };
}

export async function mutateNovelMessage(novelId: string, messageId: string, content?: string) {
  if (content !== undefined && !content.trim()) return;
  assertSessionStorageReady();
  const release = beginNovelMutation(novelId);
  if (!release) throw new Error('正在生成或保存，请完成后再编辑消息。');
  try {
    invalidateNovelPostTurn(novelId);
    const state = useTavernStore.getState();
    const novel = state.novels.find((item) => item.id === novelId);
    const meta = state.novelConversationMeta[novelId];
    if (!novel || !meta) throw new Error('会话不存在。');
    const messages = await completeWorkingMessages(novelId);
    const target = messages.find((message) => message.id === messageId);
    if (!target) throw new Error('消息不存在，请刷新会话后重试。');
    if (target.status === 'streaming') throw new Error('请先停止生成。');
    const next = content === undefined ? messages.filter((message) => message.id !== messageId)
      : messages.map((message) => message.id === messageId
        ? { ...message, content: content.trim(), updatedAt: nowIso() } : message);
    await saveWorkingSession(novel, next, clearDerivedConversationMemory(meta));
  } finally { release(); }
}

export async function mutateNovelSlot(
  novelId: string,
  operation: 'create' | 'switch' | 'rename' | 'delete' | 'rollback',
  slotId?: string,
  name?: string,
  withEcho = false,
): Promise<NovelSlotOpResult> {
  assertSessionStorageReady();
  const release = beginNovelMutation(novelId);
  if (!release) return { ok: false, reason: 'streaming' };
  try {
    const state = useTavernStore.getState();
    const novel = state.novels.find((item) => item.id === novelId);
    const meta = state.novelConversationMeta[novelId];
    if (!novel || !meta) return { ok: false, reason: 'missing' };
    const worldId = 'legacy';
    const messages = await completeWorkingMessages(novelId);
    if (messages.some((message) => message.status === 'streaming')) return { ok: false, reason: 'streaming' };
    const stored = Platform.OS === 'web' ? null : await readSlotBook(await getAppDatabase(), novelId, worldId);
    let book = ensureNovelSlotBook({
      book: stored ?? state.novelSlotBooks[novel.id],
      messages, meta, novelName: novel.name,
    });
    const worldChapter = undefined;
    book = flushActiveSlot(book, messages, meta, worldChapter);
    book = { ...book, slots: book.slots.map((slot) =>
      slot.id === book.activeSlotId ? { ...slot, worldId } : slot) };
    let applied: { messages: Message[]; meta: NovelConversation } | undefined;
    let restoredChapter: number | undefined;
    if (operation === 'create') {
      if (book.slots.length >= MAX_NOVEL_SAVE_SLOTS) return { ok: false, reason: 'full' };
      slotId = createNovelSaveSlotId();
      book = { ...book, slots: [...book.slots, snapshotWorkingToSlot({
        slotId, name: name?.trim() || `记忆点 ${book.slots.length}`,
        createdAt: nowIso(), messages, meta, worldId, worldChapter,
      })] };
    } else if (operation === 'rename') {
      if (!name?.trim()) return { ok: false, reason: 'missing' };
      if (!book.slots.some((slot) => slot.id === slotId)) return { ok: false, reason: 'not_found' };
      book = { ...book, slots: book.slots.map((slot) => slot.id === slotId
        ? { ...slot, name: name.trim(), updatedAt: nowIso() } : slot) };
    } else {
      const target = operation === 'rollback' ? book.previousSnapshot
        : operation === 'delete' && slotId === book.activeSlotId
          ? book.slots.find((slot) => slot.id !== slotId)
          : book.slots.find((slot) => slot.id === slotId);
      if (!target) return { ok: false, reason: operation === 'rollback' ? 'no_rollback' : 'not_found' };
      if (operation === 'delete' && book.slots.length <= 1) return { ok: false, reason: 'last_slot' };
      const changesWorking = operation !== 'delete' || slotId === book.activeSlotId;
      if (changesWorking) {
        // Pre-v15 native persistence stripped snapshot bodies. Do not silently
        // replace live history with an unrecoverable empty checkpoint.
        if ((!target.snapshotVersion && target.messages.length === 0) ||
            (target.worldId && target.worldId !== worldId)) {
          return { ok: false, reason: 'unavailable' };
        }
        applied = applySlotToWorking(target, novelId, novel.name);
        restoredChapter = target.worldChapter;
        applied.meta.regressionEcho = operation === 'switch' && withEcho
          ? buildRegressionEchoFromWorking({ messages, shortTermMemories: meta.shortTermMemories }) || undefined
          : undefined;
        invalidateNovelPostTurn(novelId);
      }
      if (operation === 'delete') {
        book = { ...book, activeSlotId: changesWorking ? target.id : book.activeSlotId,
          slots: book.slots.filter((slot) => slot.id !== slotId),
          previousSnapshot: book.previousSnapshot?.id === slotId ? null : book.previousSnapshot };
      } else if (operation === 'rollback') {
        book = { ...book, activeSlotId: target.id, previousSnapshot: null,
          slots: book.slots.some((slot) => slot.id === target.id)
            ? book.slots.map((slot) => slot.id === target.id ? target : slot)
            : [...book.slots.slice(0, MAX_NOVEL_SAVE_SLOTS - 1), target] };
      } else if (target.id !== book.activeSlotId) {
        book = { ...book, activeSlotId: target.id,
          previousSnapshot: book.slots.find((slot) => slot.id === book.activeSlotId) ?? null };
      }
      slotId = target.id;
    }
    if (applied) {
      await saveWorkingSession(novel, applied.messages, applied.meta, book, restoredChapter);
    } else {
      if (Platform.OS !== 'web') await (async () => {
        const db = await getAppDatabase();
        await runDatabaseWrite(db, async (tx) => {
          await ensureNovelExists(tx, novelId);
          await writeSlotBook(tx, novelId, worldId, book);
        });
      })();
      await publishDurablePatch({ novelSlotBooks: {
        ...useTavernStore.getState().novelSlotBooks, [novel.id]: book,
      } });
    }
    return { ok: true, slotId };
  } finally { release(); }
}

configureNovelPersistenceReporter((novelPersistencePending, novelPersistenceError) => {
  useTavernStore.setState({ novelPersistencePending, novelPersistenceError });
});
