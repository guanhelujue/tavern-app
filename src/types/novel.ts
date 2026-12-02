/* eslint-disable @typescript-eslint/no-unused-vars */
import type { ContentBanFlags } from '@/constants/content-bans';
import type { ContentScalePreset } from '@/constants/content-scale';
import type { NovelLoreCollection, NovelLoreTypeId } from '@/constants/novel-lore';
import type { NovelMapRecord } from '@/types/novel-map';
import type { ReplyLengthPreset } from '@/constants/reply-length';
import type { ModelCapability } from '@/constants/provider-capabilities';
import type { CharacterAiSummary, CharacterDossierV2 } from '@/types/character-dossier-v2';
import type { CharacterFilingState } from './character-filing';
import type { NovelCastCharacter, NovelCharacterWorkspace, NovelCharacterDossier, NovelLoreEntry, NovelRelationGraph } from './character';
import type { NovelChapter, NovelChapterAudit, NovelForeshadowing } from './chapter';
import type { NovelOutline, NovelOutlineVersion, NovelOutlineProposal, NovelCreationBlueprint, NovelProjectBrief, NovelDialogueSample, NovelStyleFeature, NovelChapterBackup, NovelContinuationStats, NovelContinuationSettings } from './novel-writing';
import type { NovelSceneState, NovelStoryAnalysis, NovelStoryFactProjection } from './story-state';
import type { NovelForecast, NovelContinuationPlan, NovelContinuationBranch, NovelGenerationJob, NovelStorySnapshot, NovelRewriteAudit } from './continuation';
import type { NovelCastCharacterPrivacy } from './provider';
import type { EntityTimestamps } from './session';

export type Novel = {
  id: string;
  /** Monotonic SQLite canon revision. Native DB is authoritative. */
  canonRevision?: number;
  name: string;
  /**
   * Auto-derived short blurb from work intro (list / legacy).
   * Not injected into chat prompts.
   */
  shortIntro: string;
  /**
   * Full work intro (create AI basis + display).
   * Not injected into chat prompts.
   */
  detailedIntro: string;
  /** Fixed narrative system prompt saved at novel creation. */
  systemPrompt: string;
  /** Full-text writing style guidance injected into every novel turn. */
  writingStyle: string;
  /** Prompt template for compressing each turn into short-term (近期) memory. */
  shortTermMemoryPrompt: string;
  /** Prompt template for merging short-term batch into mid-term (过往) memory. */
  midTermMemoryPrompt: string;
  /** Prompt template for merging mid-term batch into long-term summary. */
  longTermMemoryPrompt: string;
  playerName: string;
  /**
   * @deprecated Mirrored from the first `cast` entry with `isProtagonist`.
   * Freeform extra notes — prefer cast.notes / structured cast fields.
   */
  playerPersona: string;
  /**
   * @deprecated Mirrored from first protagonist cast.motive.
   */
  playerMotive: string;
  /** @deprecated Mirrored from protagonist cast. */
  playerProfession: string;
  /** @deprecated Mirrored from protagonist cast. */
  playerAge: string;
  /** @deprecated Mirrored from protagonist cast. */
  playerGender: string;
  /** @deprecated Mirrored from protagonist cast. */
  playerHeight: string;
  /** @deprecated Mirrored from protagonist cast. */
  playerWeight: string;
  /** @deprecated Mirrored from protagonist cast. */
  playerAppearance: string;
  /** @deprecated Mirrored from protagonist cast. */
  playerPersonality: string;
  /** @deprecated Mirrored from protagonist cast. */
  playerSpeechStyle: string;
  /** @deprecated Mirrored from protagonist cast. */
  playerBackground: string;
  /** @deprecated Mirrored from protagonist cast. */
  playerHabits: string;
  /** @deprecated Mirrored from protagonist cast. */
  playerStrengths: string;
  /** @deprecated Mirrored from protagonist cast. */
  playerWeaknesses: string;
  /** @deprecated Mirrored from protagonist cast. */
  playerSecrets: string;
  /** @deprecated Mirrored from protagonist cast.privacy. */
  playerPrivacy?: NovelCastCharacterPrivacy;
  worldName: string;
  /** World setting: era, tech/magic, social rules (injected as【世界设定】). */
  worldEra: string;
  /** @deprecated Removed from UI; kept empty for persist compatibility. */
  worldConflict: string;
  /** @deprecated Removed from UI; kept empty for persist compatibility. */
  worldTone: string;
  /** @deprecated No longer shown or injected; saved empty to cut chat tokens. */
  mainPlot: string;
  /** @deprecated No longer shown or injected; saved empty to cut chat tokens. */
  initialStoryState: string;
  /** Soft rules the AI must follow while roleplaying (游玩规则). */
  gameRules: string;
  /**
   * @deprecated Status bar removed; always normalized to empty string for persist compatibility.
   */
  statusBar?: string;
  /**
   * When true, after each AI reply generate 4 suggested next routes.
   * Toggled in create step 3 / novel edit (default off).
   */
  autoSuggestRoutes: boolean;
  /**
   * When false: don't use knowledge-base relation graphs for cast generation
   * or prompt injection. Default true for new novels; old novels may turn off
   * to avoid stale / incorrect relation data.
   */
  /** @deprecated Relation-graph functionality was removed. Retained for import compatibility. */
  relationGraphEnabled: boolean;
  /** Persisted dossier appearance id. Display-only — does not affect prompt injection. */
  characterCardAppearanceId: string;
  /** Cast characters for this novel. */
  cast: NovelCastCharacter[];
  /** Human-operated character library metadata. Never injected as a character card. */
  characterWorkspace?: NovelCharacterWorkspace;
  /** Character knowledge (worldbook-style; inject only when mentioned). */
  characterDossiers: NovelCharacterDossier[];
  /**
   * Non-character lore / settings (worlds, places, factions, items…).
   * Worldbook-style: inject only when mentioned.
   */
  loreEntries: NovelLoreEntry[];
  /** User-created atlas volumes. Built-in volumes are supplied by the app. */
  loreCollections?: NovelLoreCollection[];
  /** Built-in atlas volumes hidden by the author; atlas-custom is never hidden. */
  hiddenLoreCollectionIds?: string[];
  loreMaps?: NovelMapRecord[];
  /**
   * @deprecated Legacy relation-graph payload retained for old imports only.
   * Demo only — not injected into chat / character generation yet.
   */
  relationGraphs: NovelRelationGraph[];
  /** @deprecated Always empty; novel opening messages removed. Kept for persisted data shape. */
  openingMessage: string;
  /** @deprecated Historical per-novel model; retained for persisted data only. Writing uses the global model. */
  defaultModelId: string;
  /** @deprecated Historical per-novel route; retained for persisted data only. */
  defaultProviderId?: string;
  /** Local file URI for novel cover image. */
  coverImageUri?: string;
  /** Local file URI for chat background image. */
  chatBackgroundUri?: string;
  /** Image opacity for chat background, 0–1 (1 = fully opaque). */
  chatBackgroundOpacity: number;
  /** Imported / generated chapter list (continuation pipeline). Empty for fresh novels. */
  chapters?: NovelChapter[];
  /** Foreshadowing ledger (Phase C). */
  foreshadowings?: NovelForeshadowing[];
  /** Chapter audit history (Phase C). */
  audits?: NovelChapterAudit[];
  /** Whole-book outline / volume plan (Phase D). */
  outline?: NovelOutline;
  /** Immutable snapshots of accepted/manual outline changes. */
  outlineVersions?: NovelOutlineVersion[];
  /** AI/user proposals waiting for explicit acceptance or rejection. */
  outlineProposals?: NovelOutlineProposal[];
  /** Stable creation contract generated by the four-question workshop. */
  foundationPrompt?: string;
  /** Unified story blueprint generated during guided creation. */
  creationBlueprint?: NovelCreationBlueprint;
  /** Author-owned foundation for workbench novels. */
  projectBrief?: NovelProjectBrief;
  /** Per-character dialogue samples (Phase D voice injection). */
  dialogueSamples?: NovelDialogueSample[];
  /** Togglable writing-style feature pool (Phase D). */
  styleFeatures?: NovelStyleFeature[];
  /** Versioned chapter backups for one-step rollback (Phase E). */
  chapterBackups?: NovelChapterBackup[];
  /** Per-task token/call usage for the continuation pipeline (Phase E). */
  continuationStats?: NovelContinuationStats;
  /** Continuation pipeline settings. */
  continuationSettings?: NovelContinuationSettings;
  /** StoryState 分析产物（断更续写 / 结局重写）。 */
  novelStoryAnalysis?: NovelStoryAnalysis;
  sceneState?: NovelSceneState;
  characterFiling?: CharacterFilingState;
  novelStoryFacts?: NovelStoryFactProjection[];
  /** 路线推演列表（非正史）。 */
  novelForecasts?: NovelForecast[];
  /** 用户选中的续写路线计划。 */
  novelContinuationPlans?: NovelContinuationPlan[];
  /** 结局重写分支列表。 */
  novelBranches?: NovelContinuationBranch[];
  /** 耗时任务记录（分析/推演/写章）。 */
  novelGenerationJobs?: NovelGenerationJob[];
  /** 确认后正史快照（回滚）。 */
  novelStorySnapshots?: NovelStorySnapshot[];
  /** 重写审查历史（8 维审查报告）。 */
  novelRewriteAudits?: NovelRewriteAudit[];
  /** Incomplete novel kept on the shelf for later editing. */
  isDraft: boolean;
  /** Legacy wizard progress, retained when reading older backups. */
  createStep: 1 | 2 | 3;
  /**
   * Legacy import-source metadata. Retained for backups only;
   * all novels open in the same workspace regardless of source.
   */
  isContinuationProject?: boolean;
  /** Retired data retained only to round-trip older backups. */
  quickTravel?: {
    activeWorldId?: string;
    worlds?: { id: string; cast?: NovelCastCharacter[]; [key: string]: unknown }[];
    [key: string]: unknown;
  };
} & EntityTimestamps;

export type CreateNovelInput = Omit<Novel, 'id' | 'createdAt' | 'updatedAt' | 'quickTravel'>;
