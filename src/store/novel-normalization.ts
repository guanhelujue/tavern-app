import {
normalizeCharacterCardAppearanceId
} from '@/constants/character-card-appearances';
import {
DEFAULT_CONTENT_BAN_FLAGS,
normalizeContentBanFlags,
} from '@/constants/content-bans';
import {
DEFAULT_CONTENT_SCALE_PRESET,
normalizeContentScalePreset,
} from '@/constants/content-scale';
import {
defaultImageGenerationSettings
} from '@/constants/image-models';
import {
DEFAULT_LONG_TERM_MEMORY_PROMPT,
DEFAULT_MID_TERM_MEMORY_PROMPT,
DEFAULT_NOVEL_SYSTEM_PROMPT,
DEFAULT_SHORT_TERM_MEMORY_PROMPT,
resolveLongTermMemoryPrompt,
resolveMidTermMemoryPrompt,
resolveNovelSystemPrompt,
resolveShortTermMemoryPrompt,
} from '@/constants/novel-memory';
import { DEFAULT_PROVIDERS } from '@/constants/providers';
import {
CHAT_FONT_SIZE_DEFAULT,
clampChatFontSize,
normalizeChatFontFamily
} from '@/constants/reading';
import {
DEFAULT_COLOR_SCHEME_PREFERENCE
} from '@/constants/theme';
import { normalizeWritingStyle } from '@/constants/writing-styles';
import { normalizeCharacterAiSummary } from '@/features/character-dossier-v2/ai-summary';
import { normalizeCharacterDossierV2 } from '@/features/character-dossier-v2/model';
import {
normalizeCharacterBiographies
} from '@/services/character-biography-storage';
import {
invalidateNovelDerivedState
} from '@/services/novel-derived-invalidation';
import {
defaultGenerationSettings,
getActiveProvider as getActiveProviderFromApiSettings,
resolveAgentApiSettings as resolveAgentApiSettingsFromApiSettings,
resolveApiSettings as resolveApiSettingsFromApiSettings
} from '@/store/tavern-store-api-settings';
import type {
ApiSettings,
ContentStyleSettings,
ContextSettings,
GenerationSettings,
ImageProviderConfig,
LlmProvider,
Novel,
NovelAgentId,
NovelCastCharacter,
NovelGenerationJob,
NovelLoreEntry
} from '@/types/tavern';
import { normalizeAliases } from '@/utils/helpers';
import { ensureNovelDossiers,normalizeCastPrivacyFields } from '@/utils/novel-dossiers';
import {
clampChatBackgroundOpacity,
DEFAULT_CHAT_BACKGROUND_OPACITY,
toStoredNovelImageRef
} from '@/utils/novel-images';
import { ensureNovelLoreCollections,ensureNovelLoreEntries,normalizeHiddenLoreCollectionIds } from '@/utils/novel-lore';
import { normalizeNovelMaps } from '@/utils/novel-maps';
import {
ensureProtagonistCastMigrated,
mirrorProtagonistToPlayerFields,
normalizePlayerProfileFields
} from '@/utils/novel-player';
import {
linkRelationTargetsToCast,
normalizeCastRelations
} from '@/utils/novel-relations';
import { normalizeWritingModSettings } from '@/utils/writing-mods';
import { normalizeWritingPromptExtensions } from '@/utils/writing-prompt-extensions';
import { Platform } from 'react-native';
import type { AppearanceSettings,ExportSettings,NovelPromptDefaults,TavernState } from './tavern-types';
export function stripProviderSecret(provider: LlmProvider) {
  const { apiKey: _apiKey, ...safeProvider } = provider;
  return safeProvider;
}

export function stripImageProviderSecret(provider: ImageProviderConfig) {
  const { apiKey: _apiKey, ...safeProvider } = provider;
  return safeProvider;
}

export function stripGenerationSecret(settings: GenerationSettings) {
  return settings;
}

export function normalizeCastPrivacy(
  privacy: Novel['cast'][number]['privacy'] | null | undefined,
): Novel['cast'][number]['privacy'] | undefined {
  return normalizeCastPrivacyFields(privacy);
}

export function normalizeCastCharacter(
  character: Partial<Novel['cast'][number]> | null | undefined,
  index: number,
): Novel['cast'][number] {
  const privacy = normalizeCastPrivacy(character?.privacy);
  const portraitFocus =
    character?.portraitFocus &&
    Number.isFinite(character.portraitFocus.eyeX) &&
    Number.isFinite(character.portraitFocus.eyeY)
      ? {
          eyeX: Math.min(1, Math.max(0, character.portraitFocus.eyeX)),
          eyeY: Math.min(1, Math.max(0, character.portraitFocus.eyeY)),
          ...(Number.isFinite(character.portraitFocus.confidence)
            ? {
                confidence: Math.min(1, Math.max(0, character.portraitFocus.confidence ?? 0)),
              }
            : {}),
          ...(character.portraitFocus.detector === 'mlkit' || character.portraitFocus.detector === 'opencv'
            ? { detector: character.portraitFocus.detector }
            : {}),
        }
      : undefined;
  const dossierV2 = character?.dossierV2
    ? normalizeCharacterDossierV2(character.dossierV2, character)
    : undefined;
  const storedDossierV2 = dossierV2
    ? {
        ...dossierV2,
        private: {
          ...dossierV2.private,
          ...(dossierV2.private.portraitUri?.trim()
            ? {
                portraitUri: toStoredNovelImageRef(dossierV2.private.portraitUri.trim()),
              }
            : { portraitUri: undefined }),
        },
      }
    : undefined;
  const aiSummary = storedDossierV2
    ? normalizeCharacterAiSummary(character?.aiSummary, character ?? {}, storedDossierV2)
    : undefined;

  return {
    id:
      typeof character?.id === 'string' && character.id.trim()
        ? character.id.trim()
        : `cast-${index}-${Date.now()}`,
    name: character?.name?.trim() ?? '',
    aliases: normalizeAliases(character?.aliases)
      .filter((alias) => alias.toLowerCase() !== (character?.name?.trim() ?? '').toLowerCase()),
    profession: character?.profession?.trim() ?? '',
    age: character?.age?.trim() ?? '',
    gender: character?.gender?.trim() ?? '',
    height: character?.height?.trim() ?? '',
    weight: character?.weight?.trim() ?? '',
    birthplace: character?.birthplace?.trim() ?? '',
    affiliation: character?.affiliation?.trim() ?? '',
    appearance: character?.appearance?.trim() ?? '',
    personality: character?.personality?.trim() ?? '',
    speechStyle: character?.speechStyle?.trim() ?? '',
    background: character?.background?.trim() ?? '',
    isProtagonist: character?.isProtagonist === true,
    ...(character?.contextMode === 'resident' || character?.contextMode === 'onDemand'
      ? { contextMode: character.contextMode }
      : {}),
    ...(Array.isArray(character?.relatedVolumeIds)
      ? {
          relatedVolumeIds: [...new Set(character.relatedVolumeIds
            .filter((id): id is string => typeof id === 'string')
            .map((id) => id.trim())
            .filter(Boolean))],
        }
      : {}),
    motive: character?.motive?.trim() ?? '',
    strengths: character?.strengths?.trim() ?? '',
    weaknesses: character?.weaknesses?.trim() ?? '',
    ...(() => {
      const relations = normalizeCastRelations(character?.relations);
      return relations ? { relations } : {};
    })(),
    ...(typeof character?.portraitUri === 'string' && character.portraitUri.trim()
      ? { portraitUri: toStoredNovelImageRef(character.portraitUri.trim()) }
      : {}),
    ...(portraitFocus ? { portraitFocus } : {}),
    ...(privacy ? { privacy } : {}),
    ...(storedDossierV2 ? { dossierV2: storedDossierV2 } : {}),
    ...(aiSummary ? { aiSummary } : {}),
    ...(() => {
      const biographies = normalizeCharacterBiographies(character?.biographies);
      return biographies.length ? { biographies } : {};
    })(),
  };
}

export function detachCharacterBiographies(character: NovelCastCharacter) {
  const biographies = normalizeCharacterBiographies(character.biographies);
  const { biographies: _biographies, ...persistentCharacter } = character;
  return { character: persistentCharacter as NovelCastCharacter, biographies };
}

export function retireObsoleteGenerationJob(job: NovelGenerationJob): NovelGenerationJob {
  if (job.kind === 'analyze' && ['queued', 'running', 'paused'].includes(job.status)) {
    return { ...job, status: 'cancelled', currentStep: '全书扫描已下线', updatedAt: new Date().toISOString() };
  }
  return job.kind === 'batch' && job.status !== 'completed' && job.status !== 'cancelled'
    ? { ...job, status: 'cancelled', currentStep: '批量写作已移除，已生成章节保留', updatedAt: new Date().toISOString() }
    : job;
}

export const hydratedLoreArrays = new WeakSet<NovelLoreEntry[]>();

export function normalizeNovel(novel: Novel, previous?: Novel): Novel {
  // Drop retired mode markers from normalized output while accepting them at
  // the persistence boundary for old backups.
  const {
    creationMode: _legacyCreationMode,
    agentMode: _legacyAgentMode,
    agentReviewMode: _legacyAgentReviewMode,
    ...novelFields
  } = novel as Novel & {
    creationMode?: unknown;
    agentMode?: unknown;
    agentReviewMode?: unknown;
  };
  const rawCast = Array.isArray(novel.cast)
    ? novel.cast.map((item, index) => normalizeCastCharacter(item, index))
    : [];

  const cast = ensureProtagonistCastMigrated(rawCast, novel).map((item, index) =>
    normalizeCastCharacter(item, index),
  );
  const linkedCast = cast.map((item, index) =>
    normalizeCastCharacter(
      {
        ...item,
        relations: linkRelationTargetsToCast(item.relations, cast),
      },
      index,
    ),
  );
  const playerMirror = mirrorProtagonistToPlayerFields(linkedCast);

  return {
    ...novelFields,
    systemPrompt: resolveNovelSystemPrompt(novel.systemPrompt),
    writingStyle: normalizeWritingStyle(novel.writingStyle),
    shortTermMemoryPrompt: resolveShortTermMemoryPrompt(novel.shortTermMemoryPrompt),
    midTermMemoryPrompt: resolveMidTermMemoryPrompt(novel.midTermMemoryPrompt),
    longTermMemoryPrompt: resolveLongTermMemoryPrompt(novel.longTermMemoryPrompt),
    playerName: playerMirror.playerName,
    playerPersona: playerMirror.playerPersona,
    playerMotive: playerMirror.playerMotive,
    ...normalizePlayerProfileFields(playerMirror),
    worldName: novel.worldName?.trim() ?? '',
    worldEra: novel.worldEra?.trim() ?? novel.creationBlueprint?.storyCore?.worldEra?.trim() ?? '',
    worldConflict: novel.worldConflict?.trim() ?? '',
    worldTone: novel.worldTone?.trim() ?? '',
    mainPlot: novel.mainPlot?.trim() ?? '',
    initialStoryState: novel.initialStoryState?.trim() ?? '',
    gameRules: novel.gameRules?.trim() ?? '',
    statusBar: '',
    autoSuggestRoutes: Boolean(novel.autoSuggestRoutes),
    characterCardAppearanceId: normalizeCharacterCardAppearanceId(novel.characterCardAppearanceId),
    // Opening messages removed; keep empty for old persisted novels.
    openingMessage: '',
    isDraft: Boolean(novel.isDraft),
    createStep:
      novel.createStep === 2 || novel.createStep === 3 || novel.createStep === 1
        ? novel.createStep
        : 1,
    // Historical backup metadata only; source no longer selects a creation mode.
    isContinuationProject: Boolean(novel.isContinuationProject),
    foundationPrompt: novel.foundationPrompt?.trim() || undefined,
    creationBlueprint: novel.creationBlueprint ?? undefined,
    projectBrief: novel.projectBrief
      ? {
          premise: novel.projectBrief.premise?.trim() ?? '',
          theme: novel.projectBrief.theme?.trim() ?? '',
          protagonistArc: novel.projectBrief.protagonistArc?.trim() ?? '',
          ending: novel.projectBrief.ending?.trim() ?? '',
          plannedChapters: Number.isFinite(novel.projectBrief.plannedChapters)
            ? Math.max(1, Math.min(10_000, Math.round(novel.projectBrief.plannedChapters)))
            : 20,
          firstChapterGoal: novel.projectBrief.firstChapterGoal?.trim() ?? '',
        }
      : undefined,
    cast: linkedCast,
    characterDossiers: ensureNovelDossiers({
      cast: linkedCast,
      characterDossiers: novel.characterDossiers,
    }),
    loreEntries: previous && novel.loreEntries === previous.loreEntries ? previous.loreEntries : ensureNovelLoreEntries(novel),
    loreCollections: ensureNovelLoreCollections(novel.loreCollections),
    hiddenLoreCollectionIds: normalizeHiddenLoreCollectionIds(novel.hiddenLoreCollectionIds),
    loreMaps: previous && novel.loreMaps === previous.loreMaps ? previous.loreMaps : normalizeNovelMaps(novel.loreMaps),
    // Legacy field retained for import compatibility; graph functionality was removed.
    relationGraphs: [],
    coverImageUri: novel.coverImageUri?.trim()
      ? toStoredNovelImageRef(novel.coverImageUri.trim())
      : undefined,
    chatBackgroundUri: novel.chatBackgroundUri?.trim()
      ? toStoredNovelImageRef(novel.chatBackgroundUri.trim())
      : undefined,
    chatBackgroundOpacity: clampChatBackgroundOpacity(
      novel.chatBackgroundOpacity ?? DEFAULT_CHAT_BACKGROUND_OPACITY,
    ),
    novelGenerationJobs: novel.novelGenerationJobs?.map(retireObsoleteGenerationJob),
  };
}

export const getActiveProvider = getActiveProviderFromApiSettings;

export const resolveApiSettings = resolveApiSettingsFromApiSettings;

export const resolveAgentApiSettings = resolveAgentApiSettingsFromApiSettings;

export const defaultContextSettings: ContextSettings = {
  globalSystemPrompt:
    'You are the roleplay engine for a Tavern-like chat app. Follow the message hierarchy carefully and preserve immersive continuity.',
  authorsNote: '',
  jailbreak: '',
};

export function markNovelChapterStateStale(novel: Novel, fromChapterIndex: number) {
  return invalidateNovelDerivedState(
    novel,
    novel.novelStoryAnalysis ?? null,
    fromChapterIndex,
  ).novel;
}

export const defaultAppearanceSettings: AppearanceSettings = {
  colorScheme: DEFAULT_COLOR_SCHEME_PREFERENCE,
  motionEnabled: true,
  chatFontFamily: 'song',
  chatFontSize: CHAT_FONT_SIZE_DEFAULT,
};

export const defaultExportSettings: ExportSettings = {
  directoryUri: '',
  directoryLabel: '',
  format: 'txt',
  includeTimestamp: true,
};

export function normalizeExportSettings(settings?: Partial<ExportSettings> | null): ExportSettings {
  return {
    directoryUri: settings?.directoryUri?.trim() ?? '',
    directoryLabel: settings?.directoryLabel?.trim() ?? '',
    format: settings?.format === 'md' ? 'md' : 'txt',
    includeTimestamp:
      typeof settings?.includeTimestamp === 'boolean'
        ? settings.includeTimestamp
        : defaultExportSettings.includeTimestamp,
  };
}

export const defaultContentStyleSettings: ContentStyleSettings = {
  defaultWritingStyle: '',
  ...normalizeWritingPromptExtensions(),
  ...normalizeWritingModSettings(),
  contentScalePreset: DEFAULT_CONTENT_SCALE_PRESET,
  bans: { ...DEFAULT_CONTENT_BAN_FLAGS },
};

export function normalizeContentStyleSettings(
  settings?: Partial<ContentStyleSettings> | null,
): ContentStyleSettings {
  return {
    defaultWritingStyle: normalizeWritingStyle(settings?.defaultWritingStyle),
    ...normalizeWritingPromptExtensions(settings),
    ...normalizeWritingModSettings(settings),
    contentScalePreset: normalizeContentScalePreset(settings?.contentScalePreset),
    bans: normalizeContentBanFlags(settings?.bans),
  };
}

export const defaultNovelPromptDefaults: NovelPromptDefaults = {
  systemPrompt: DEFAULT_NOVEL_SYSTEM_PROMPT,
  shortTermMemoryPrompt: DEFAULT_SHORT_TERM_MEMORY_PROMPT,
  midTermMemoryPrompt: DEFAULT_MID_TERM_MEMORY_PROMPT,
  longTermMemoryPrompt: DEFAULT_LONG_TERM_MEMORY_PROMPT,
};

export function normalizeNovelPromptDefaults(
  settings?: Partial<NovelPromptDefaults> | null,
): NovelPromptDefaults {
  return {
    systemPrompt: resolveNovelSystemPrompt(settings?.systemPrompt),
    shortTermMemoryPrompt: resolveShortTermMemoryPrompt(settings?.shortTermMemoryPrompt),
    midTermMemoryPrompt: resolveMidTermMemoryPrompt(settings?.midTermMemoryPrompt),
    longTermMemoryPrompt: resolveLongTermMemoryPrompt(settings?.longTermMemoryPrompt),
  };
}

export const initialState: TavernState = {
  novels: [],
  novelConversations: {},
  novelInspirationChats: {},
  novelConversationMeta: {},
  novelSlotBooks: {},
  novelConversationRevisions: {},
  novelWorldSessions: {},
  legacyWorldbook: [],
  ...defaultContextSettings,
  providers: { ...DEFAULT_PROVIDERS },
  generationSettings: defaultGenerationSettings,
  imageGenerationSettings: Platform.OS === 'web'
    ? defaultImageGenerationSettings
    : { providerId: '', providers: {} },
  appearanceSettings: defaultAppearanceSettings,
  exportSettings: defaultExportSettings,
  novelPromptDefaults: defaultNovelPromptDefaults,
  contentStyleSettings: defaultContentStyleSettings,
  writingStyleTemplates: [],
  novelPersistenceError: '',
  novelPersistencePending: 0,
  databaseMode: 'pending',
  migrationError: '',
  providerSecretsWarning: '',
  hasHydrated: false,
  novelRecoveryItems: [],
};

export function normalizeAppearanceSettings(
  settings?: Partial<AppearanceSettings> | null,
): AppearanceSettings {
  const colorScheme =
    settings?.colorScheme === 'light' ||
    settings?.colorScheme === 'dark' ||
    settings?.colorScheme === 'system'
      ? settings.colorScheme
      : DEFAULT_COLOR_SCHEME_PREFERENCE;
  return {
    colorScheme,
    motionEnabled: settings?.motionEnabled !== false,
    chatFontFamily: normalizeChatFontFamily(settings?.chatFontFamily),
    chatFontSize: clampChatFontSize(settings?.chatFontSize ?? CHAT_FONT_SIZE_DEFAULT),
  };
}

export function resolveNovelAgentApiSettings(
  providers: Record<string, LlmProvider>,
  generationSettings: GenerationSettings,
  agentId: NovelAgentId,
): ApiSettings {
  return resolveAgentApiSettings(providers, generationSettings, agentId);
}
