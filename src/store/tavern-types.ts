import {
type ChatFontFamilyId
} from '@/constants/reading';
import {
type ChatSessionKind
} from '@/constants/session-config';
import {
type ColorSchemePreference
} from '@/constants/theme';
import type { SceneInspirationChatMessage } from '@/features/scene-inspiration/domain';
import { type StoryImportCandidate,type StoryImportReport } from '@/features/story-import/model';
import { type NovelRecoveryItem } from '@/services/novel-recovery';
import {
type NovelRelationInferenceReport
} from '@/services/novel-relation-inference';
import {
type NovelEventEvidence
} from '@/services/novel-rewrite-pipeline';
import type {
ConfirmNovelChapterResult,
ContentStyleSettings,
CreateNovelInput,
GenerationSettings,
ImageGenerationSettings,
ImageProviderConfig,
LlmProvider,
Message,
Novel,
NovelCastCharacter,
NovelChapter,
NovelChapterAudit,
NovelCharacterDossier,
NovelCharacterRuntimeInput,
NovelContinuationSettings,
NovelConversation,
NovelForeshadowing,
NovelGenerationJob,
NovelInjectionToggles,
NovelLoreCollection,
NovelLoreEntry,
NovelOutline,
NovelSlotBook,
SaveNovelOutlineProposalInput,
SessionCustomConfig,
WorldbookEntry,
WritingStyleTemplate
} from '@/types/tavern';
import { type ChatSessionExportBundle } from '@/utils/chat-session-io';
import type { ImportedNovelText } from '@/utils/novel-import';
import {
type NovelOutlineGenerationOptions
} from '@/utils/novel-outline-options';

export type NovelSlotOpResult =
  | { ok: true; slotId?: string }
  | {
      ok: false;
      reason: 'missing' | 'full' | 'not_found' | 'last_slot' | 'streaming' | 'no_rollback' | 'unavailable';
    };

export type AppearanceSettings = {
  colorScheme: ColorSchemePreference;
  /** Enables cinematic transitions and decorative motion across the interface. */
  motionEnabled: boolean;
  /** Chat bubble body font family. */
  chatFontFamily: ChatFontFamilyId;
  /** Chat bubble body font size (px). */
  chatFontSize: number;
};

export type ExportSettings = {
  /** Android SAF directory URI. Empty = share sheet / browser download. */
  directoryUri: string;
  /** Friendly label for the settings UI. */
  directoryLabel: string;
  /** txt or markdown body export. */
  format: 'txt' | 'md';
  /** When true, file name includes `-{timestamp}`. */
  includeTimestamp: boolean;
};

export type NovelPromptDefaults = {
  systemPrompt: string;
  shortTermMemoryPrompt: string;
  midTermMemoryPrompt: string;
  longTermMemoryPrompt: string;
};

export type TavernState = {
  novels: Novel[];
  novelConversations: Record<string, Message[]>;
  /** Local, non-canon inspiration transcript. Never injected into novel writing context. */
  novelInspirationChats: Record<string, SceneInspirationChatMessage[]>;
  novelConversationMeta: Record<string, NovelConversation>;
  /** IF-style progress branches per novel (world settings stay on Novel). */
  novelSlotBooks: Record<string, NovelSlotBook>;
  novelConversationRevisions: Record<string, number>;
  novelWorldSessions: Record<string, { messages: Message[]; meta: NovelConversation }>;
  /** Preserved for round-tripping historical global bindings. */
  legacyWorldbook: WorldbookEntry[];
  globalSystemPrompt: string;
  authorsNote: string;
  jailbreak: string;
  providers: Record<string, LlmProvider>;
  generationSettings: GenerationSettings;
  imageGenerationSettings: ImageGenerationSettings;
  appearanceSettings: AppearanceSettings;
  exportSettings: ExportSettings;
  novelPromptDefaults: NovelPromptDefaults;
  contentStyleSettings: ContentStyleSettings;
  writingStyleTemplates: WritingStyleTemplate[];
  databaseMode: DatabaseMode;
  migrationError: string;
  providerSecretsWarning: string;
  hasHydrated: boolean;
  novelRecoveryItems: NovelRecoveryItem[];
  novelPersistenceError: string;
  novelPersistencePending: number;
};

export type TavernActions = {
  createNovel: (input: CreateNovelInput) => string;
  updateNovel: (novelId: string, input: Partial<CreateNovelInput>) => void;
  appendNovelInspirationMessage: (
    novelId: string,
    message: SceneInspirationChatMessage,
  ) => void;
  deleteNovel: (novelId: string) => Promise<void>;
  ensureNovelConversation: (novelId: string) => void;
  resolveNovelRecovery: (item: NovelRecoveryItem, action: 'save_partial' | 'abandon') => Promise<void>;
  hydrateNovelConversation: (novelId: string) => Promise<void>;
  hydrateNovelChapterContent: (chapterId: string) => Promise<void>;
  hydrateRecentNovelChapters: (
    novelId: string,
    options?: { limit?: number; beforeChapterIndex?: number },
  ) => Promise<void>;
  /** Flush working conversation into the active save slot (for accurate slot list). */
  syncActiveNovelSlot: (novelId: string) => void;
  /** Freeze current progress as a memory point (stay on the live line). */
  createNovelSaveSlot: (novelId: string, name?: string) => Promise<NovelSlotOpResult>;
  /** Hard-load a memory point; optional Re:0 echo from the line being left. */
  switchNovelSaveSlot: (
    novelId: string,
    slotId: string,
    options?: { withEcho?: boolean },
  ) => Promise<NovelSlotOpResult>;
  renameNovelSaveSlot: (novelId: string, slotId: string, name: string) => Promise<NovelSlotOpResult>;
  deleteNovelSaveSlot: (novelId: string, slotId: string) => Promise<NovelSlotOpResult>;
  /** One-step undo of the last memory-point load. */
  rollbackNovelSaveSlot: (novelId: string) => Promise<NovelSlotOpResult>;
  /** Clear【回归残响】on the live line without changing messages. */
  clearNovelRegressionEcho: (novelId: string) => NovelSlotOpResult;
  editNovelMessage: (novelId: string, messageId: string, content: string) => Promise<void>;
  deleteNovelMessage: (novelId: string, messageId: string) => Promise<void>;
  /** Edit a user message, drop all following turns, and generate a fresh AI reply. */
  cancelNovelMessage: (novelId: string) => boolean;
  addProvider: (input?: Partial<LlmProvider>) => string;
  updateProvider: (providerId: string, updates: Partial<Omit<LlmProvider, 'id' | 'isActive'>>) => void;
  setProviderApiKey: (providerId: string, apiKey: string) => void;
  removeProvider: (providerId: string) => void;
  setActiveProvider: (providerId: string) => void;
  setProviderFetchedModels: (providerId: string, models: string[]) => void;
  setProviderSelectedModel: (providerId: string, modelId: string) => void;
  updateProviderModelSettings: (
    providerId: string,
    modelId: string,
    settings: Partial<import('@/types/tavern').ProviderModelSettings>,
  ) => void;
  hydrateProviderSecrets: () => Promise<void>;
  updateGenerationSettings: (settings: Partial<GenerationSettings>) => void;
  updateImageGenerationSettings: (settings: Partial<ImageGenerationSettings>) => void;
  addImageProvider: (input?: Partial<ImageProviderConfig>) => string;
  updateImageProvider: (
    providerId: string,
    updates: Partial<Omit<ImageProviderConfig, 'id'>>,
  ) => void;
  setImageProviderApiKey: (providerId: string, apiKey: string) => void;
  removeImageProvider: (providerId: string) => void;
  updateAppearanceSettings: (settings: Partial<AppearanceSettings>) => void;
  updateExportSettings: (settings: Partial<ExportSettings>) => void;
  updateNovelPromptDefaults: (settings: Partial<NovelPromptDefaults>) => void;
  updateContentStyleSettings: (settings: Partial<ContentStyleSettings>) => void;
  updateNovelStoryMemories: (
    novelId: string,
    updates: {
      longTermMemory: string;
      midTermMemories: string[];
      shortTermMemories: string[];
    },
  ) => Promise<void>;
  updateNovelInjectionToggles: (
    novelId: string,
    toggles: Partial<NovelInjectionToggles>,
  ) => void;
  /** Toggle the 8-5-1 memory system on/off for a novel conversation. */
  updateNovelMemorySystemToggle: (
    novelId: string,
    enabled: boolean,
  ) => void;
  /**
   * Generate supporting-character dossiers from a bounded text source and
   * append them to the novel's cast. The default remains the latest AI reply.
   */
  generateNovelSupportingCharacters: (
    novelId: string,
    options?: {
      source?: 'current-reply' | 'current-chapter' | 'all-text';
      /** Return review candidates without mutating the cast. */
      previewOnly?: boolean;
    },
  ) => Promise<NovelCastCharacter[]>;
  /** Novel-level V2 dossier appearance. */
  updateNovelCharacterCardAppearanceId: (novelId: string, appearanceId: string) => void;
  updateNovelCharacterDossiers: (novelId: string, dossiers: NovelCharacterDossier[]) => void;
  updateNovelCharacterRuntime: (novelId: string, characterId: string, input: NovelCharacterRuntimeInput) => void;
  initializeNovelCharacterFiling: (novelId: string) => void;
  recordNovelCharacterFilingTurn: (novelId: string, turnId: string, text: string, worldId?: string | null) => void;
  refreshNovelCharacterFiling: (novelId: string, worldId?: string | null) => Promise<void>;
  dismissNovelCharacterCandidate: (novelId: string, candidateId: string) => void;
  acceptNovelCharacterCandidate: (novelId: string, candidateId: string) => void;
  /** Replace novel lore / settings knowledge entries. */
  updateNovelLoreEntries: (novelId: string, update: NovelLoreEntry[] | ((current: NovelLoreEntry[]) => NovelLoreEntry[])) => void;
  /** Replace user-created world-atlas volumes. */
  updateNovelLoreCollections: (novelId: string, collections: NovelLoreCollection[]) => void;
  /** Upsert cast roster and sync knowledge-base entries from structured character fields. */
  /** Upsert cast roster; when `pivotId` is set, write that card's relations into the main graph. */
  updateNovelCastCharacters: (
    novelId: string,
    cast: Novel['cast'],
    options?: {
      pivotId?: string;
      /** Metadata-only edits preserve authored dossier text. Defaults to true. */
      refreshContentFromCast?: boolean;
    },
  ) => void;
  /** Read the complete cast and reconcile all in-cast relationships in one AI pass. */
  inferNovelCharacterRelations: (novelId: string) => Promise<NovelRelationInferenceReport>;
  /**
   * Delete a knowledge-base character card: remove matching cast + dossier atomically
   * so ensureNovelDossiers cannot resurrect it from leftover cast.
   */
  deleteNovelKnowledgeCharacter: (novelId: string, dossierId: string) => boolean;
  mergeNovelShortTermMemories: (novelId: string) => Promise<void>;
  updateSessionContextLength: (
    kind: ChatSessionKind,
    sessionId: string,
    contextLength: number,
  ) => void;
  updateSessionCustomConfig: (
    kind: ChatSessionKind,
    sessionId: string,
    updates: Partial<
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
    >,
  ) => void;
  importSessionBundle: (bundle: ChatSessionExportBundle) => Promise<void>;
  buildNovelBackup: (novelId: string) => Promise<ChatSessionExportBundle>;
  updateNovelAppearance: (
    novelId: string,
    updates: Partial<Pick<Novel, 'chatBackgroundUri' | 'chatBackgroundOpacity'>>,
  ) => void;
  // ── Novel continuation workbench ──────────────────────────────────────────
  /** Explicit user saves wait for durable storage before publishing changes. */
  saveNovelChapter: (novelId: string, chapter: NovelChapter) => Promise<void>;
  appendNovelChapters: (novelId: string, chapters: NovelChapter[]) => Promise<void>;
  importNovelText: (novelId: string, imported: ImportedNovelText) => Promise<void>;
  /** Add a chapter (draft or final) as a streaming checkpoint. */
  addNovelChapter: (novelId: string, chapter: NovelChapter) => void;
  /** Update a chapter's editable fields in place. */
  updateNovelChapter: (
    novelId: string,
    chapterId: string,
    updates: Partial<Pick<NovelChapter, 'title' | 'summary' | 'goal' | 'content' | 'planning' | 'targetWords'>>,
  ) => void;
  /** Promote a draft chapter to final (accept into the book). */
  finalizeNovelChapter: (novelId: string, chapterId: string) => Promise<void>;
  /** Delete a chapter. */
  deleteNovelChapter: (novelId: string, chapterId: string) => void;
  /** Record a chapter audit result. */
  saveNovelChapterAudit: (
    novelId: string,
    audit: Pick<
      NovelChapterAudit,
      'chapterId' | 'chapterIndex' | 'issues' | 'passed' | 'modelId'
      | 'sourceFingerprint' | 'stale'
    >,
  ) => void;
  /** Replace the foreshadowing ledger. */
  replaceNovelForeshadowings: (novelId: string, items: NovelForeshadowing[]) => void;
  /** Save an AI outline result as a proposal; canonical outline remains unchanged. */
  saveNovelOutlineProposal: (
    novelId: string,
    input: SaveNovelOutlineProposalInput,
  ) => string | null;
  /** Accept a proposal only if its base outline is still current. */
  acceptNovelOutlineProposal: (
    novelId: string,
    proposalId: string,
  ) => { ok: true } | { ok: false; reason: 'missing' | 'conflict' | 'invalid' };
  /** Reject a pending proposal without changing the canonical outline. */
  rejectNovelOutlineProposal: (novelId: string, proposalId: string) => void;
  /** Permanently remove one outline proposal record without changing the outline. */
  deleteNovelOutlineProposal: (novelId: string, proposalId: string) => void;
  /** Remove one historical outline snapshot without changing the current outline. */
  deleteNovelOutlineVersion: (novelId: string, versionId: string) => void;
  /** Save the novel outline and create a history snapshot. */
  saveNovelOutlineAtScope: (
    novelId: string,
    scopeId: string,
    outline: NovelOutline,
    reason?: string,
  ) => void;
  /** Apply only reviewed story materials in one state update, rejecting stale previews. */
  applyNovelStoryImport: (
    novelId: string,
    candidate: StoryImportCandidate,
    selectedIds: string[],
    baseFingerprint: string,
  ) => StoryImportReport;
  /** Clear a scoped outline while keeping its last snapshot for recovery. */
  clearNovelOutlineAtScope: (novelId: string, scopeId: string, reason?: string) => void;
  /** Update continuation pipeline settings. */
  updateNovelContinuationSettings: (
    novelId: string,
    updates: Partial<NovelContinuationSettings>,
  ) => void;
  /** Record per-task usage stats for the continuation pipeline. */
  recordNovelContinuationUsage: (
    novelId: string,
    task: string,
    tokens: number,
  ) => void;
  /** Push a versioned backup of a chapter's current content. */
  backupNovelChapter: (novelId: string, chapterId: string) => void;
  /** Restore a chapter from a backup entry. */
  rollbackNovelChapter: (novelId: string, chapterId: string, backupId: string) => Promise<void>;
  // ── AI continuation pipeline (async orchestrators) ─────────────────────────
  /** Run rule audit + LLM fact-check on a chapter and persist the report. */
  auditNovelChapter: (novelId: string, chapterId: string) => Promise<void>;
  /** AI-generate the whole-book outline (volumes + chapter goals). */
  generateNovelOutline: (novelId: string, options?: NovelOutlineGenerationOptions) => Promise<void>;
  /** 依据已选路线生成对应段落大纲（追加为新的卷，从下一章编号开始）。 */
  generateNovelOutlineForPlan: (
    novelId: string,
    planId: string,
    options?: NovelOutlineGenerationOptions,
  ) => Promise<void>;
  // ── 续写 / 结局重写（postive.md）──────────────────────────────────────────
  /** 把状态分析结果同步到知识库（角色卡 / lore）。返回报告。 */
  syncNovelKnowledgeBase: (novelId: string, options?: { refreshGenerated?: boolean }) => import('@/services/novel-knowledge-sync').KnowledgeSyncReport;
  /** 全文检索 + LLM 精炼角色档案（appearance/personality/privacy/evidence 等）。 */
  enrichNovelCharacters: (
    novelId: string,
    options?: { onProgress?: (step: string) => void },
  ) => Promise<{ enriched: number }>;
  /** 更新角色的 SFW/NSFW 预写种子（检索增强的输入，不被 LLM 覆盖）。 */
  updateNovelCharacterSeeds: (
    novelId: string,
    characterId: string,
    seeds: { sfwSeed?: string; nsfwSeed?: string },
  ) => void;
  /** 路线推演（非正史），生成 3 条候选路线。 */
  createNovelForecast: (
    novelId: string,
    options: {
      mode: 'continue' | 'ending';
      divergenceChapter: number;
      userGuide: { endingPreference: string; targetLength: string; mustKeep: string; mustAvoid: string };
      onProgress?: (message: string) => void;
    },
  ) => Promise<string>;
  /** 选中一条路线，生成 ContinuationPlan（仍非正史）。 */
  selectNovelForecastRoute: (novelId: string, forecastId: string, routeId: string) => void;
  /** Append one manual writing round to the selected chapter draft. */
  rewriteNovelNextChapter: (
    novelId: string,
    options?: {
      planId?: string;
      userGuide?: { endingPreference: string; targetLength: string; mustKeep: string; mustAvoid: string };
      userInstruction?: string;
      planning?: NovelChapter['planning'];
      targetWords?: number;
      finishChapter?: boolean;
      /** Prior canon passages selected by the caller for this particular writing request. */
      eventEvidence?: readonly NovelEventEvidence[];
      targetChapterIndex?: number;
      branchId?: string;
      resumeJobId?: string;
      onDelta?: (delta: string) => void;
    },
  ) => Promise<string | null>;
  undoNovelChapterLastRound: (novelId: string, chapterId: string) => Promise<void>;
  resumeNovelGenerationJob: (novelId: string, jobId: string) => Promise<string | null>;
  abandonNovelGenerationJob: (novelId: string, jobId: string) => void;
  retryNovelGenerationJob: (novelId: string, jobId: string) => Promise<string | null>;
  /** 8 维审查一章（结果挂 novelRewriteAudits）。 */
  auditRewriteChapter: (novelId: string, chapterId: string) => Promise<void>;
  /** 确认草稿为正式章节：提取状态增量 → 更新 StoryState → 快照 → （可选分支）。 */
  confirmNovelChapter: (
    novelId: string,
    chapterId: string,
    options?: { branchId?: string; snapshotLabel?: string; override?: boolean },
  ) => Promise<ConfirmNovelChapterResult>;
  /** 在分支内确认草稿（写入分支，不动正史）。 */
  confirmBranchChapter: (
    novelId: string,
    branchId: string,
    chapterId: string,
    options?: { snapshotLabel?: string },
  ) => Promise<void>;
  /** AI 修订草稿：仅采用明显更优的修订版，保留原稿版本。 */
  reviseNovelChapter: (
    novelId: string,
    chapterId: string,
    options?: { allowStructural?: boolean },
  ) => Promise<{ adopted: boolean; score: number }>;
  /** 回滚到快照。 */
  /** 记录 / 更新耗时任务。 */
  upsertNovelGenerationJob: (
    novelId: string,
    job: Partial<NovelGenerationJob> & { jobId: string; kind: NovelGenerationJob['kind']; mode: NovelGenerationJob['mode'] },
  ) => void;
  retryDatabaseMigration: () => Promise<void>;
  retryNovelPersistence: () => Promise<void>;
  setHasHydrated: (hasHydrated: boolean) => void;
};

export type TavernStore = TavernState & TavernActions;

export type PersistedProvider = Omit<LlmProvider, 'apiKey'>;

export type PersistedGenerationSettings = GenerationSettings;

export type PersistedImageProvider = Omit<ImageProviderConfig, 'apiKey'>;

export type PersistedImageGenerationSettings = Omit<ImageGenerationSettings, 'providers'> & {
  providers: Record<string, PersistedImageProvider>;
};

export type DatabaseMode = 'pending' | 'migrating' | 'sqlite' | 'web-fallback' | 'migration-failed';

export type PersistedTavernState = Omit<
  Pick<
    TavernState,
    | 'novels'
    | 'novelInspirationChats'
    | 'novelConversationMeta'
    | 'novelSlotBooks'
    | 'novelWorldSessions'
    | 'globalSystemPrompt'
    | 'authorsNote'
    | 'jailbreak'
    | 'appearanceSettings'
    | 'exportSettings'
    | 'novelPromptDefaults'
    | 'contentStyleSettings'
    | 'writingStyleTemplates'
  >,
  never
> & {
  novelSessionLayout?: 'workbench';
  novelConversations?: Record<string, Message[]>;
  providers: Record<string, PersistedProvider>;
  generationSettings: PersistedGenerationSettings;
  imageGenerationSettings: PersistedImageGenerationSettings;
  worldbookEntries?: WorldbookEntry[];
  legacyWorldbook?: WorldbookEntry[];
  worldbook?: WorldbookEntry[];
  apiSettings?: {
    provider?: string;
    baseUrl?: string;
    apiKey?: string;
    model?: string;
    temperature?: number;
    maxTokens?: number;
    contextWindowMessages?: number;
    streamingEnabled?: boolean;
  };
};
