import { commitNovelCommand, forgetNovelCommands } from '@/application/novel-command';
import {
normalizeCharacterCardAppearanceId
} from '@/constants/character-card-appearances';
import {
DEFAULT_NOVEL_SYSTEM_PROMPT,
resolveLongTermMemoryPrompt,
resolveMidTermMemoryPrompt,
resolveNovelSystemPrompt,
resolveShortTermMemoryPrompt
} from '@/constants/novel-memory';
import { normalizeWritingStyle } from '@/constants/writing-styles';
import {
removeNovelFromDatabase
} from '@/db/novel-write-repository';
import { closeGenerationTasksForNovel } from '@/features/novel-knowledge/generation-task-registry';
import { detachCharacterBiographies,normalizeNovel } from '@/store/novel-normalization';
import {
normalizeCharacterBiographies,
saveCharacterBiographies
} from '@/services/character-biography-storage';
import { drainAndDeleteNovel } from '@/services/novel-coordinator';
import {
invalidateNovelPostTurn,
} from '@/services/novel-post-turn-validity';
import {
createEmptyNovelConversation
} from '@/domain/persistence/novel-persistence';
import type { TavernActions,TavernStore } from '@/store/tavern-types';
import type {
Novel
} from '@/types/tavern';
import {
clampChatBackgroundOpacity,
toStoredNovelImageRef
} from '@/utils/novel-images';
import { normalizeNovelMaps } from '@/utils/novel-maps';
import {
normalizePlayerProfileFields
} from '@/utils/novel-player';
import {
ensureNovelSlotBook
} from '@/utils/novel-slots';
import {
normalizeNovelConversation,
} from '@/utils/session-config';

type Context = { get: () => TavernStore; set: import('zustand').StoreApi<TavernStore>['setState'] } & Pick<typeof import('@/store/tavern-store'), 'publishDurablePatch' | 'assertSessionStorageReady'>;
export function createLibraryActions(context: Context): Pick<TavernActions, 'createNovel' | 'appendNovelInspirationMessage' | 'updateNovel' | 'deleteNovel' | 'updateNovelAppearance'> {
  const { get, set, publishDurablePatch, assertSessionStorageReady } = context;
  const pendingBiographies = new Map<string, unknown>();
  function saveBiographies(novelId: string, characterId: string, entries: unknown) {
    const key = JSON.stringify(['biographies', novelId, characterId]);
    pendingBiographies.set(key, entries);
    const writeLatest = async () => {
      const value = pendingBiographies.get(key);
      if (value === undefined) return;
      await saveCharacterBiographies({ novelId, characterId }, value);
      if (pendingBiographies.get(key) === value) pendingBiographies.delete(key);
    };
    void commitNovelCommand(novelId, writeLatest, writeLatest, undefined, key).catch(() => undefined);
  }
  return {
createNovel: (input) => {
        const timestamp = new Date().toISOString();
        const novelId = `novel-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
        const isDraft = Boolean(input.isDraft);
        const detachedCast = (Array.isArray(input.cast) ? input.cast : [])
          .map(detachCharacterBiographies);
        const novel: Novel = normalizeNovel(
          {
          id: novelId,
          name: input.name.trim() || (isDraft ? '未命名草稿' : ''),
          shortIntro: input.shortIntro.trim(),
          detailedIntro: input.detailedIntro.trim(),
          systemPrompt: resolveNovelSystemPrompt(input.systemPrompt),
          writingStyle: normalizeWritingStyle(input.writingStyle),
          shortTermMemoryPrompt: resolveShortTermMemoryPrompt(input.shortTermMemoryPrompt),
          midTermMemoryPrompt: resolveMidTermMemoryPrompt(
            typeof input.midTermMemoryPrompt === 'string' ? input.midTermMemoryPrompt : '',
          ),
          longTermMemoryPrompt: resolveLongTermMemoryPrompt(input.longTermMemoryPrompt),
          playerName: input.playerName.trim(),
          playerPersona: input.playerPersona.trim(),
          playerMotive: input.playerMotive.trim(),
          ...normalizePlayerProfileFields(input),
          worldName: input.worldName.trim(),
          worldEra: input.worldEra.trim(),
          worldConflict: input.worldConflict.trim(),
          worldTone: input.worldTone.trim(),
          mainPlot: input.mainPlot.trim(),
          initialStoryState: input.initialStoryState?.trim() ?? '',
          gameRules: input.gameRules?.trim() ?? '',
          statusBar: '',
          autoSuggestRoutes: Boolean(input.autoSuggestRoutes),
          relationGraphEnabled: false,
          characterCardAppearanceId: normalizeCharacterCardAppearanceId(input.characterCardAppearanceId),
          cast: detachedCast.map((item) => item.character),
          characterDossiers: Array.isArray(input.characterDossiers)
            ? input.characterDossiers
            : [],
          loreEntries: Array.isArray(input.loreEntries) ? input.loreEntries : [],
          loreMaps: normalizeNovelMaps(input.loreMaps),
          relationGraphs: [],
          chapters: Array.isArray(input.chapters) ? input.chapters : [],
          foreshadowings: Array.isArray(input.foreshadowings) ? input.foreshadowings : [],
          audits: Array.isArray(input.audits) ? input.audits : [],
          outline: input.outline ?? undefined,
          outlineVersions: Array.isArray(input.outlineVersions) ? input.outlineVersions : [],
          outlineProposals: Array.isArray(input.outlineProposals) ? input.outlineProposals : [],
          foundationPrompt: input.foundationPrompt?.trim() || undefined,
          creationBlueprint: input.creationBlueprint ?? undefined,
          projectBrief: input.projectBrief ?? undefined,
          dialogueSamples: Array.isArray(input.dialogueSamples) ? input.dialogueSamples : [],
          styleFeatures: Array.isArray(input.styleFeatures) ? input.styleFeatures : [],
          chapterBackups: Array.isArray(input.chapterBackups) ? input.chapterBackups : [],
          continuationStats: input.continuationStats ?? undefined,
          continuationSettings: input.continuationSettings ?? undefined,
          openingMessage: '',
          defaultModelId: input.defaultModelId.trim(),
          defaultProviderId: input.defaultProviderId?.trim() || undefined,
          coverImageUri: input.coverImageUri?.trim()
            ? toStoredNovelImageRef(input.coverImageUri.trim())
            : undefined,
          chatBackgroundUri: input.chatBackgroundUri?.trim()
            ? toStoredNovelImageRef(input.chatBackgroundUri.trim())
            : undefined,
          chatBackgroundOpacity: input.chatBackgroundOpacity,
          isDraft,
          createStep: input.createStep ?? 1,
          isContinuationProject: Boolean(input.isContinuationProject),
          createdAt: timestamp,
          updatedAt: timestamp,
          },
        );

        const emptyMeta = createEmptyNovelConversation(novelId, novel.name, timestamp);
        const slotBook = ensureNovelSlotBook({
          messages: [],
          meta: emptyMeta,
          novelName: novel.name,
        });

        set((state) => ({
          novels: [novel, ...state.novels],
          novelConversations: {
            ...state.novelConversations,
            [novelId]: [],
          },
          novelConversationMeta: {
            ...state.novelConversationMeta,
            [novelId]: emptyMeta,
          },
          novelSlotBooks: {
            ...state.novelSlotBooks,
            [novelId]: slotBook,
          },
        }));

        
        for (const item of detachedCast) {
          if (!item.biographies.length) continue;
          saveBiographies(novelId, item.character.id, item.biographies);
        }


        return novelId;
      },
appendNovelInspirationMessage: (novelId, message) => {
        const content = message.content.trim();
        if (!content) return;
        set((state) => ({
          novelInspirationChats: {
            ...state.novelInspirationChats,
            [novelId]: [
              ...(state.novelInspirationChats[novelId] ?? []),
              { ...message, content },
            ].slice(-200),
          },
        }));
      },
updateNovel: (novelId, input) => {
        const detachedInputCast = Array.isArray(input.cast)
          ? input.cast
              .map(detachCharacterBiographies)
          : null;
        const biographyUpdates = Array.isArray(input.cast)
          ? input.cast
              .filter((character) => Object.prototype.hasOwnProperty.call(character, 'biographies'))
              .map((character) => ({
                characterId: character.id,
                biographies: normalizeCharacterBiographies(character.biographies),
              }))
          : [];
        set((state) => {
          const timestamp = new Date().toISOString();
          const existing = state.novels.find((item) => item.id === novelId);

          if (!existing) {
            return state;
          }

          const isDraft =
            input.isDraft === undefined ? Boolean(existing.isDraft) : Boolean(input.isDraft);
          const nextName =
            (typeof input.name === 'string' ? input.name.trim() : '') ||
            (isDraft ? existing.name || '未命名草稿' : existing.name);
          const openingId = `${novelId}-opening`;
          const currentMessages = state.novelConversations[novelId];

          // Drop legacy opening bubbles; novels no longer use opening messages.
          let nextConversations = state.novelConversations;

          if (currentMessages?.some((message) => message.id === openingId)) {
            nextConversations = {
              ...state.novelConversations,
              [novelId]: currentMessages.filter((message) => message.id !== openingId),
            };
          }

          const nextPlayerProfile = normalizePlayerProfileFields({
            ...existing,
            ...input,
          });

          return {
            novels: state.novels.map((novel) =>
              novel.id === novelId
                ? normalizeNovel(
                    {
                      ...novel,
                      name: nextName,
                      shortIntro: input.shortIntro?.trim() ?? existing.shortIntro,
                      detailedIntro: input.detailedIntro?.trim() ?? existing.detailedIntro,
                      systemPrompt:
                        (typeof input.systemPrompt === 'string'
                          ? input.systemPrompt.trim()
                          : '') ||
                        existing.systemPrompt ||
                        DEFAULT_NOVEL_SYSTEM_PROMPT,
                      writingStyle: normalizeWritingStyle(
                        input.writingStyle ?? existing.writingStyle,
                      ),
                      shortTermMemoryPrompt: resolveShortTermMemoryPrompt(
                        typeof input.shortTermMemoryPrompt === 'string'
                          ? input.shortTermMemoryPrompt
                          : existing.shortTermMemoryPrompt,
                      ),
                      midTermMemoryPrompt: resolveMidTermMemoryPrompt(
                        typeof input.midTermMemoryPrompt === 'string'
                          ? input.midTermMemoryPrompt
                          : existing.midTermMemoryPrompt,
                      ),
                      longTermMemoryPrompt: resolveLongTermMemoryPrompt(
                        typeof input.longTermMemoryPrompt === 'string'
                          ? input.longTermMemoryPrompt
                          : existing.longTermMemoryPrompt,
                      ),
                      playerName:
                        typeof input.playerName === 'string'
                          ? input.playerName.trim()
                          : existing.playerName,
                      playerPersona:
                        typeof input.playerPersona === 'string'
                          ? input.playerPersona.trim()
                          : existing.playerPersona,
                      playerMotive:
                        typeof input.playerMotive === 'string'
                          ? input.playerMotive.trim()
                          : existing.playerMotive,
                      ...nextPlayerProfile,
                      worldName:
                        typeof input.worldName === 'string'
                          ? input.worldName.trim()
                          : existing.worldName,
                      worldEra:
                        typeof input.worldEra === 'string'
                          ? input.worldEra.trim()
                          : existing.worldEra,
                      worldConflict:
                        typeof input.worldConflict === 'string'
                          ? input.worldConflict.trim()
                          : existing.worldConflict,
                      worldTone:
                        typeof input.worldTone === 'string'
                          ? input.worldTone.trim()
                          : existing.worldTone,
                      mainPlot:
                        typeof input.mainPlot === 'string'
                          ? input.mainPlot.trim()
                          : existing.mainPlot,
                      initialStoryState:
                        typeof input.initialStoryState === 'string'
                          ? input.initialStoryState.trim()
                          : (existing.initialStoryState ?? ''),
                      gameRules:
                        typeof input.gameRules === 'string'
                          ? input.gameRules.trim()
                          : (existing.gameRules ?? ''),
                      statusBar: '',
                      autoSuggestRoutes:
                        input.autoSuggestRoutes === undefined
                          ? Boolean(existing.autoSuggestRoutes)
                          : Boolean(input.autoSuggestRoutes),
                      relationGraphEnabled: false,
                      characterCardAppearanceId: normalizeCharacterCardAppearanceId(
                        input.characterCardAppearanceId ?? novel.characterCardAppearanceId,
                      ),
                      cast: detachedInputCast
                        ? detachedInputCast.map((item) => item.character)
                        : novel.cast,
                      characterDossiers: Array.isArray(input.characterDossiers)
                        ? input.characterDossiers
                        : novel.characterDossiers,
                      loreEntries: Array.isArray(input.loreEntries)
                        ? input.loreEntries
                        : novel.loreEntries,
                      loreCollections: Array.isArray(input.loreCollections)
                        ? input.loreCollections
                        : novel.loreCollections,
                      hiddenLoreCollectionIds: Array.isArray(input.hiddenLoreCollectionIds)
                        ? input.hiddenLoreCollectionIds
                        : novel.hiddenLoreCollectionIds,
                      loreMaps: Array.isArray(input.loreMaps)
                        ? input.loreMaps
                        : novel.loreMaps,
                      relationGraphs: [],
                      chapters: Array.isArray(input.chapters) ? input.chapters : novel.chapters,
                      foreshadowings: Array.isArray(input.foreshadowings)
                        ? input.foreshadowings
                        : novel.foreshadowings,
                      audits: Array.isArray(input.audits) ? input.audits : novel.audits,
                      outline: input.outline ?? novel.outline,
                      foundationPrompt: input.foundationPrompt !== undefined
                        ? input.foundationPrompt?.trim() || undefined
                        : novel.foundationPrompt,
                      creationBlueprint: input.creationBlueprint !== undefined
                        ? input.creationBlueprint ?? undefined
                        : novel.creationBlueprint,
                      projectBrief: input.projectBrief ?? novel.projectBrief,
                      dialogueSamples: Array.isArray(input.dialogueSamples)
                        ? input.dialogueSamples
                        : novel.dialogueSamples,
                      styleFeatures: Array.isArray(input.styleFeatures)
                        ? input.styleFeatures
                        : novel.styleFeatures,
                      chapterBackups: Array.isArray(input.chapterBackups)
                        ? input.chapterBackups
                        : novel.chapterBackups,
                      continuationStats: input.continuationStats ?? novel.continuationStats,
                      continuationSettings:
                        input.continuationSettings ?? novel.continuationSettings,
                      openingMessage: '',
                      defaultModelId:
                        typeof input.defaultModelId === 'string'
                          ? input.defaultModelId.trim()
                          : existing.defaultModelId,
                      defaultProviderId:
                        input.defaultProviderId !== undefined
                          ? input.defaultProviderId?.trim() || undefined
                          : existing.defaultProviderId,
                      coverImageUri:
                        Object.prototype.hasOwnProperty.call(input, 'coverImageUri')
                          ? input.coverImageUri?.trim()
                            ? toStoredNovelImageRef(input.coverImageUri.trim())
                            : undefined
                          : existing.coverImageUri,
                      chatBackgroundUri:
                        Object.prototype.hasOwnProperty.call(input, 'chatBackgroundUri')
                          ? input.chatBackgroundUri?.trim()
                            ? toStoredNovelImageRef(input.chatBackgroundUri.trim())
                            : undefined
                          : existing.chatBackgroundUri,
                      chatBackgroundOpacity:
                        input.chatBackgroundOpacity === undefined
                          ? existing.chatBackgroundOpacity
                          : input.chatBackgroundOpacity,
                      isDraft,
                      createStep:
                        input.createStep === 2 ||
                        input.createStep === 3 ||
                        input.createStep === 1
                          ? input.createStep
                          : (novel.createStep ?? 1),
                      updatedAt: timestamp,
                    }, novel,
                  )
                : novel,
            ),
            novelConversations: nextConversations,
            novelConversationMeta: state.novelConversationMeta[novelId]
              ? {
                  ...state.novelConversationMeta,
                  [novelId]: {
                    ...normalizeNovelConversation(state.novelConversationMeta[novelId]),
                    title: nextName,
                    updatedAt: timestamp,
                  },
                }
              : state.novelConversationMeta,
          };
        });
        const updated = get().novels.find((item) => item.id === novelId);
        if (updated) {
          
        }
        for (const item of biographyUpdates) {
          saveBiographies(novelId, item.characterId, item.biographies);
        }
      },
deleteNovel: async (novelId) => {
        assertSessionStorageReady();
        closeGenerationTasksForNovel(novelId);
        await drainAndDeleteNovel(novelId, async () => {
        invalidateNovelPostTurn(novelId);
        await removeNovelFromDatabase(novelId);
        forgetNovelCommands(novelId);
        const state = get();
        await publishDurablePatch((() => {
          const { [novelId]: _removedConversation, ...remainingConversations } =
            state.novelConversations;
          const { [novelId]: _removedInspirationChat, ...remainingInspirationChats } =
            state.novelInspirationChats;
          const { [novelId]: _removedMeta, ...remainingConversationMeta } =
            state.novelConversationMeta;
          const belongsToNovel = (key: string) => key === novelId || key.startsWith(`${novelId}::`);
          const remainingSlotBooks = Object.fromEntries(Object.entries(state.novelSlotBooks).filter(([key]) => !belongsToNovel(key)));
          const remainingWorldSessions = Object.fromEntries(Object.entries(state.novelWorldSessions).filter(([key]) => !belongsToNovel(key)));

          return {
            novels: state.novels.filter((novel) => novel.id !== novelId),
            novelConversations: remainingConversations,
            novelInspirationChats: remainingInspirationChats,
            novelConversationMeta: remainingConversationMeta,
            novelSlotBooks: remainingSlotBooks,
            novelWorldSessions: remainingWorldSessions,
          };
        })());
        });
      },
updateNovelAppearance: (novelId, updates) =>
        set((state) => {
          const timestamp = new Date().toISOString();

          return {
            novels: state.novels.map((novel) =>
              novel.id === novelId
                ? normalizeNovel({
                    ...novel,
                    ...updates,
                    chatBackgroundOpacity:
                      updates.chatBackgroundOpacity === undefined
                        ? novel.chatBackgroundOpacity
                        : clampChatBackgroundOpacity(updates.chatBackgroundOpacity),
                    updatedAt: timestamp,
                  })
                : novel,
            ),
          };
        })
  };
}
