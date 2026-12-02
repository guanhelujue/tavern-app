import { NOVEL_MESSAGE_PAGE_SIZE } from '@/constants/novel-chat';
import {
clampBubbleOpacity,
clampContextLength
} from '@/constants/session-config';
import { normalizeNovelInjectionToggles } from '@/constants/session-injection';
import { getAppDatabase } from '@/db/database';
import {
loadNovelChapterContent,
loadNovelConversationForPrompt,
loadNovelMemoryState
} from '@/db/novel-read-repository';
import { readConversationState,readSlotBook } from '@/db/novel-session-repository';
import { resolveNovelAgentApiSettings } from '@/store/novel-normalization';
import { mergeShortTermIntoLongTermMemory } from '@/services/novel-memory';
import {
invalidateNovelPostTurn,
} from '@/services/novel-post-turn-validity';
import { abandonNovelRequest,savePartialNovelRequest } from '@/services/novel-recovery';
import {
beginNovelMutation,
cancelNovelRequest as cancelActiveNovelRequest,
getActiveNovelRequestId,
isNovelMutationActive,
} from '@/services/novel-request-lifecycle';
import {
createEmptyNovelConversation
} from '@/domain/persistence/novel-persistence';
import type { TavernActions,TavernStore } from '@/store/tavern-types';
import type {
SessionCustomConfig
} from '@/types/tavern';
import {
ensureNovelSlotBook,
flushActiveSlot
} from '@/utils/novel-slots';
import {
normalizeNovelConversation,
} from '@/utils/session-config';
import { Platform } from 'react-native';

type Context = { get: () => TavernStore; set: import('zustand').StoreApi<TavernStore>['setState'] } & Pick<typeof import('@/store/tavern-store'), 'acquireNovelWriteLock' | 'releaseNovelWriteLock' | 'nowIso' | 'chooseDurableConversationMeta' | 'assertSessionStorageReady' | 'completeWorkingMessages' | 'saveWorkingSession' | 'clearDerivedConversationMemory' | 'mutateNovelMessage' | 'mutateNovelSlot'>;
export function createSessionsActions(context: Context): Pick<TavernActions, 'ensureNovelConversation' | 'resolveNovelRecovery' | 'hydrateNovelConversation' | 'hydrateNovelChapterContent' | 'hydrateRecentNovelChapters' | 'syncActiveNovelSlot' | 'createNovelSaveSlot' | 'switchNovelSaveSlot' | 'clearNovelRegressionEcho' | 'renameNovelSaveSlot' | 'deleteNovelSaveSlot' | 'rollbackNovelSaveSlot' | 'editNovelMessage' | 'deleteNovelMessage' | 'cancelNovelMessage' | 'updateNovelStoryMemories' | 'updateNovelInjectionToggles' | 'updateNovelMemorySystemToggle' | 'mergeNovelShortTermMemories' | 'updateSessionContextLength' | 'updateSessionCustomConfig'> {
  const { get, set, acquireNovelWriteLock, releaseNovelWriteLock, nowIso, chooseDurableConversationMeta, assertSessionStorageReady, completeWorkingMessages, saveWorkingSession, clearDerivedConversationMemory, mutateNovelMessage, mutateNovelSlot } = context;
  return {
ensureNovelConversation: (novelId) =>
        set((state) => {
          const novel = state.novels.find((item) => item.id === novelId);

          if (!novel) {
            return state;
          }

          const timestamp = new Date().toISOString();
          const hasConversation = Boolean(state.novelConversations[novelId]);
          const openingId = `${novelId}-opening`;

          // Also drop legacy opening bubbles. Native streaming rows stay visible
          // until the user explicitly saves or abandons the interrupted request.
          const existingMessages = state.novelConversations[novelId];
          const cleanedMessages = existingMessages
            ?.filter((message) => message.id !== openingId)
            .map((message) => {
              if (Platform.OS !== 'web' || message.status !== 'streaming') {
                return message;
              }

              const content = message.content.trim();
              const isPlaceholder = !content || content === '正在生成回复...';

              return {
                ...message,
                content: isPlaceholder
                  ? '生成中断：请点击重新生成。'
                  : `${content}\n\n（生成中断，内容可能不完整）`,
                status: isPlaceholder ? ('error' as const) : ('complete' as const),
                updatedAt: timestamp,
              };
            });

          const nextMessages = hasConversation ? (cleanedMessages ?? []) : [];
          const nextMeta = normalizeNovelConversation(
            state.novelConversationMeta[novelId] ??
              createEmptyNovelConversation(novelId, novel.name, timestamp),
          );
          const nextSlotBook = ensureNovelSlotBook({
            book: state.novelSlotBooks[novelId],
            messages: nextMessages,
            meta: nextMeta,
            novelName: novel.name,
          });

          return {
            novelConversations: {
              ...state.novelConversations,
              [novelId]: nextMessages,
            },
            novelConversationMeta: {
              ...state.novelConversationMeta,
              [novelId]: nextMeta,
            },
            novelSlotBooks: {
              ...state.novelSlotBooks,
              [novelId]: nextSlotBook,
            },
          };
        }),
resolveNovelRecovery: async (item, action) => {
        if (Platform.OS === 'web') return;
        const changed = action === 'save_partial'
          ? await savePartialNovelRequest(item)
          : await abandonNovelRequest(item);
        if (!changed.changed) return;
        set((state) => ({
          novelRecoveryItems: state.novelRecoveryItems.filter((candidate) => candidate.id !== item.id),
          novelConversations: {
            ...state.novelConversations,
            [item.novelId]: (state.novelConversations[item.novelId] ?? []).map((message) =>
              message.id === item.id ? { ...message, status: action === 'save_partial' ? 'complete' : 'cancelled', updatedAt: changed.updatedAt } : message,
            ),
          },
        }));
      },
hydrateNovelConversation: async (novelId) => {
        if (Platform.OS === 'web' || isNovelMutationActive(novelId) || getActiveNovelRequestId(novelId)) return;
        const revision = get().novelConversationRevisions[novelId] ?? 0;
        try {
          const worldId = 'legacy';
          const db = await getAppDatabase();
          const [messages, memoryState, durableMeta, slotBook] = await Promise.all([
            loadNovelConversationForPrompt(novelId, NOVEL_MESSAGE_PAGE_SIZE, worldId),
            loadNovelMemoryState(novelId, worldId),
            readConversationState(db, novelId, worldId),
            readSlotBook(db, novelId, worldId),
          ]);
          set((state) => {
            const novel = state.novels.find((item) => item.id === novelId);
            if (!novel || isNovelMutationActive(novelId) || getActiveNovelRequestId(novelId) || (state.novelConversationRevisions[novelId] ?? 0) !== revision) return state;
            const currentMeta = normalizeNovelConversation(
              state.novelConversationMeta[novelId] ??
                createEmptyNovelConversation(
                  novelId,
                  novel.name,
                  new Date().toISOString(),
                ),
            );
            const currentMessages = state.novelConversations[novelId] ?? [];
            return {
              novelConversations: {
                ...state.novelConversations,
                [novelId]: currentMessages.length > 0 ? currentMessages : messages,
              },
              novelConversationMeta: {
                ...state.novelConversationMeta,
                [novelId]: {
                  ...currentMeta,
                  ...chooseDurableConversationMeta(currentMeta, durableMeta),
                  ...memoryState,
                },
              },
              ...(slotBook ? { novelSlotBooks: { ...state.novelSlotBooks, [novel.id]: slotBook } } : {}),
            };
          });
        } catch (error) {
          if (get().databaseMode !== 'web-fallback') {
            console.warn('[novel] failed to hydrate database conversation', error);
          }
        }
      },
hydrateNovelChapterContent: async (chapterId) => {
        const owner = get().novels.find((novel) =>
          novel.chapters?.some((chapter) => chapter.id === chapterId),
        );
        const chapter = owner?.chapters?.find((item) => item.id === chapterId);
        if (!owner || !chapter || chapter.contentStatus === 'loading' || chapter.contentStatus === 'loaded') return;
        // Web keeps chapter bodies in the Zustand/AsyncStorage compatibility
        // path. Do not try to hydrate them through the native SQLite reader.
        if (Platform.OS === 'web') {
          set((state) => ({
            novels: state.novels.map((novel) => novel.id === owner.id ? {
              ...novel,
              chapters: (novel.chapters ?? []).map((item) =>
                item.id === chapterId ? { ...item, contentStatus: 'loaded' as const } : item),
            } : novel),
          }));
          return;
        }
        set((state) => ({
          novels: state.novels.map((novel) => novel.id === owner.id ? {
            ...novel,
            chapters: (novel.chapters ?? []).map((item) =>
              item.id === chapterId ? { ...item, contentStatus: 'loading' as const } : item),
          } : novel),
        }));
        try {
          const row = await loadNovelChapterContent(chapterId);
          if (!row || row.novelId !== owner.id) throw new Error('章节正文不存在');
          set((state) => ({
            novels: state.novels.map((novel) => novel.id === owner.id ? {
              ...novel,
              chapters: (novel.chapters ?? []).map((item) =>
                item.id === chapterId ? { ...item, content: row.content, contentStatus: 'loaded' as const } : item),
            } : novel),
          }));
        } catch (error) {
          set((state) => ({
            novels: state.novels.map((novel) => novel.id === owner.id ? {
              ...novel,
              chapters: (novel.chapters ?? []).map((item) =>
                item.id === chapterId ? { ...item, contentStatus: 'error' as const } : item),
            } : novel),
          }));
          throw error;
        }
      },
hydrateRecentNovelChapters: async (novelId, options) => {
        const novel = get().novels.find((item) => item.id === novelId);
        if (!novel) return;
        const limit = Math.max(0, Math.min(20, Math.round(options?.limit ?? 3)));
        if (limit === 0) return;
        const candidates = (novel.chapters ?? [])
          .filter((chapter) => options?.beforeChapterIndex === undefined || chapter.index < options.beforeChapterIndex)
          .sort((a, b) => b.index - a.index)
          .slice(0, limit);
        await Promise.all(candidates.map((chapter) =>
          get().hydrateNovelChapterContent(chapter.id),
        ));
      },
syncActiveNovelSlot: (novelId) =>
        set((state) => {
          const novel = state.novels.find((item) => item.id === novelId);
          const meta = state.novelConversationMeta[novelId];
          const messages = state.novelConversations[novelId];

          if (!novel || !meta) {
            return state;
          }

          const book = ensureNovelSlotBook({
            book: state.novelSlotBooks[novelId],
            messages: messages ?? [],
            meta,
            novelName: novel.name,
          });

          return {
            novelSlotBooks: {
              ...state.novelSlotBooks,
              [novelId]: flushActiveSlot(book, messages ?? [], meta),
            },
          };
        }),
createNovelSaveSlot: (novelId, name) => mutateNovelSlot(novelId, 'create', undefined, name),
switchNovelSaveSlot: (novelId, slotId, options) => mutateNovelSlot(novelId, 'switch', slotId, undefined, options?.withEcho),
clearNovelRegressionEcho: (novelId) => {
        const state = get();
        const meta = state.novelConversationMeta[novelId];
        if (!meta) {
          return { ok: false, reason: 'missing' };
        }

        if (!meta.regressionEcho?.trim()) {
          return { ok: true };
        }

        set({
          novelConversationMeta: {
            ...state.novelConversationMeta,
            [novelId]: {
              ...meta,
              regressionEcho: undefined,
              updatedAt: new Date().toISOString(),
            },
          },
        });

        return { ok: true };
      },
renameNovelSaveSlot: (novelId, slotId, name) => mutateNovelSlot(novelId, 'rename', slotId, name),
deleteNovelSaveSlot: (novelId, slotId) => mutateNovelSlot(novelId, 'delete', slotId),
rollbackNovelSaveSlot: (novelId) => mutateNovelSlot(novelId, 'rollback'),
editNovelMessage: (novelId, messageId, content) => mutateNovelMessage(novelId, messageId, content),
deleteNovelMessage: (novelId, messageId) => mutateNovelMessage(novelId, messageId),
cancelNovelMessage: (novelId) => {
        const requestId = getActiveNovelRequestId(novelId);
        if (!requestId) {
          return false;
        }
        const timestamp = new Date().toISOString();
        set((current) => ({
          novelConversationMeta: {
            ...current.novelConversationMeta,
            [novelId]: {
              ...normalizeNovelConversation(
                current.novelConversationMeta[novelId] ??
                  createEmptyNovelConversation(novelId, '未命名小说', timestamp),
              ),
              activeRequestId: requestId,
              requestStatus: 'cancelling',
              updatedAt: timestamp,
            },
          },
        }));
        cancelActiveNovelRequest(novelId);
        return true;
      },
updateNovelStoryMemories: async (novelId, updates) => {
        assertSessionStorageReady();
        const release = beginNovelMutation(novelId);
        if (!release) throw new Error('正在生成或保存，请完成后再修改记忆。');
        try {
          invalidateNovelPostTurn(novelId);
          const state = get();
          const novel = state.novels.find((item) => item.id === novelId);
          if (!novel) throw new Error('小说不存在。');
          const base = state.novelConversationMeta[novelId] ?? createEmptyNovelConversation(novelId, novel.name, nowIso());
          const meta = { ...clearDerivedConversationMemory(base), ...updates,
            midTermMemories: updates.midTermMemories.map((item) => item.trim()).filter(Boolean),
            shortTermMemories: updates.shortTermMemories.map((item) => item.trim()).filter(Boolean),
            memoryStale: false, updatedAt: nowIso() };
          await saveWorkingSession(novel, await completeWorkingMessages(novelId), meta);
        } finally { release(); }
      },
updateNovelInjectionToggles: (novelId, toggles) =>
        set((state) => {
          const timestamp = new Date().toISOString();
          const novel = state.novels.find((item) => item.id === novelId);
          const base = normalizeNovelConversation(
            state.novelConversationMeta[novelId] ??
              createEmptyNovelConversation(novelId, novel?.name ?? '未命名小说', timestamp),
          );

          return {
            novelConversationMeta: {
              ...state.novelConversationMeta,
              [novelId]: {
                ...base,
                injectionToggles: normalizeNovelInjectionToggles({
                  ...base.injectionToggles,
                  ...toggles,
                }),
                updatedAt: timestamp,
              },
            },
          };
        }),
updateNovelMemorySystemToggle: (novelId, enabled) =>
        set((state) => {
          const timestamp = new Date().toISOString();
          const novel = state.novels.find((item) => item.id === novelId);
          const base = normalizeNovelConversation(
            state.novelConversationMeta[novelId] ??
              createEmptyNovelConversation(novelId, novel?.name ?? '未命名小说', timestamp),
          );

          return {
            novelConversationMeta: {
              ...state.novelConversationMeta,
              [novelId]: {
                ...base,
                memorySystemEnabled: enabled !== false,
                updatedAt: timestamp,
              },
            },
          };
        }),
mergeNovelShortTermMemories: async (novelId) => {
        const lockOwner = acquireNovelWriteLock(novelId, 'mergeNovelShortTermMemories');
        if (!lockOwner) throw new Error('当前作品已有任务进行中，请稍后再试。');
        try {
        assertSessionStorageReady();
        const state = get();
        const novel = state.novels.find((item) => item.id === novelId);
        const timestamp = new Date().toISOString();
        const sessionMeta = normalizeNovelConversation(
          state.novelConversationMeta[novelId] ??
            createEmptyNovelConversation(novelId, novel?.name ?? '未命名小说', timestamp),
        );

        if (
          !novel ||
          (sessionMeta.shortTermMemories.length === 0 && sessionMeta.midTermMemories.length === 0)
        ) {
          return;
        }

        const apiSettings = resolveNovelAgentApiSettings(
          state.providers,
          state.generationSettings,
          'memory',
        );

        const flushed = await mergeShortTermIntoLongTermMemory({
          apiSettings,
          signal: lockOwner.signal,
          memoryMaxTokens: state.generationSettings.memoryMaxTokens,
          novel,
          longTermMemory: sessionMeta.longTermMemory,
          shortTermMemories: sessionMeta.shortTermMemories,
          midTermMemories: sessionMeta.midTermMemories,
        });
        if (lockOwner.signal.aborted) throw Object.assign(new Error('已取消记忆合并。'), { name: 'AbortError' });
        const current = get();
        const latest = current.novelConversationMeta[novelId];
        if (!latest || latest.longTermMemory !== sessionMeta.longTermMemory
          || JSON.stringify(latest.midTermMemories) !== JSON.stringify(sessionMeta.midTermMemories)
          || JSON.stringify(latest.shortTermMemories) !== JSON.stringify(sessionMeta.shortTermMemories)) {
          throw new Error('记忆在合并期间发生了变化，请重试。');
        }
        const meta = { ...latest, ...flushed, lastShortTermMemoryMessageId: undefined, updatedAt: nowIso() };
        await saveWorkingSession(current.novels.find((item) => item.id === novelId)!, await completeWorkingMessages(novelId), meta);
        } finally { releaseNovelWriteLock(novelId, lockOwner); }
      },
updateSessionContextLength: (kind, sessionId, contextLength) =>
        set((state) => {
          const timestamp = new Date().toISOString();
          const nextLength = clampContextLength(contextLength);

          const title = state.novels.find((item) => item.id === sessionId)?.name ?? '未命名小说';

          return {
            novelConversationMeta: {
              ...state.novelConversationMeta,
              [sessionId]: {
                ...normalizeNovelConversation(
                  state.novelConversationMeta[sessionId] ??
                    createEmptyNovelConversation(sessionId, title, timestamp),
                ),
                contextLength: nextLength,
                updatedAt: timestamp,
              },
            },
          };
        }),
updateSessionCustomConfig: (kind, sessionId, updates) =>
        set((state) => {
          const timestamp = new Date().toISOString();
          const patched: Partial<
            Pick<
              SessionCustomConfig,
              | 'mainPrompt'
              | 'prefix'
              | 'suffix'
              | 'backgroundEnabled'
              | 'bubbleOpacity'
              | 'replyLengthPreset'
              | 'boundGlobalWorldbookIds'
            >
          > = { ...updates };

          if (updates.bubbleOpacity !== undefined) {
            patched.bubbleOpacity = clampBubbleOpacity(updates.bubbleOpacity);
          }
          const title = state.novels.find((item) => item.id === sessionId)?.name ?? '未命名小说';

          return {
            novelConversationMeta: {
              ...state.novelConversationMeta,
              [sessionId]: {
                ...normalizeNovelConversation(
                  state.novelConversationMeta[sessionId] ??
                    createEmptyNovelConversation(sessionId, title, timestamp),
                ),
                ...patched,
                updatedAt: timestamp,
              },
            },
          };
        })
  };
}
