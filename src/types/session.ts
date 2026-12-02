/* eslint-disable @typescript-eslint/no-unused-vars */
import type { ContentBanFlags } from '@/constants/content-bans';
import type { ContentScalePreset } from '@/constants/content-scale';
import type { NovelLoreCollection, NovelLoreTypeId } from '@/constants/novel-lore';
import type { NovelMapRecord } from '@/types/novel-map';
import type { ReplyLengthPreset } from '@/constants/reply-length';
import type { ModelCapability } from '@/constants/provider-capabilities';
import type { CharacterAiSummary, CharacterDossierV2 } from '@/types/character-dossier-v2';
import type { CharacterFilingState } from './character-filing';
import type {
  NovelAgentStage,
  NovelDirectPlan,
  NovelCharacterBrief,
  NovelEditorReview,
} from './novel-writing';


export type ISODateString = string;

export type EntityTimestamps = {
  createdAt: ISODateString;
  updatedAt: ISODateString;
};

export type WorldbookEntry = {
  id: string;
  keys: string | string[];
  content: string;
  enabled: boolean;
  aliases?: string[];
  priority?: number;
  combinationKey?: string;
  constant?: boolean;
  maxInjectionTokens?: number;
  stale?: boolean;
  lastMatchReason?: string;
} & EntityTimestamps;

export type CreateWorldbookEntryInput = Pick<WorldbookEntry, 'keys' | 'content' | 'enabled'>;

export type ContextSettings = {
  globalSystemPrompt: string;
  authorsNote: string;
  jailbreak: string;
};

export type ChatRole = 'user' | 'assistant';

export type MessageStatus = 'complete' | 'streaming' | 'cancelled' | 'error';

export type Message = {
  id: string;
  characterId: string;
  /** Origin world, retained in portable backups and full-history reads. */
  worldId?: string;
  role: ChatRole;
  content: string;
  /** Provider-returned thinking trace, stored separately and excluded from story context. */
  reasoningContent?: string;
  status: MessageStatus;
  /** Alternate assistant (or greeting) versions; active slot is swipeIndex. */
  swipes?: string[];
  /** Index into swipes; defaults to last. */
  swipeIndex?: number;
  /** True for the opening greeting message. */
  isGreeting?: boolean;
  /** Prompt / input tokens reported by the model usage object. */
  promptTokens?: number;
  /** Completion / output tokens reported by the model usage object. */
  completionTokens?: number;
  /** Model id that produced this assistant reply (for per-model usage). */
  modelId?: string;
} & EntityTimestamps;

export type ChatMessage = Message;

/** Per-session custom prompt / worldbook / memory window. */
export type SessionCustomConfig = {
  /** Sliding history size (message count), typically 2–20. */
  contextLength: number;
  mainPrompt: string;
  prefix: string;
  suffix: string;
  worldbookEntries: WorldbookEntry[];
  /**
   * Optional bind to global worldbook entry ids.
   * - undefined: use all global entries (legacy)
   * - []: disable global worldbook for this session
   * - non-empty: only these global ids
   */
  boundGlobalWorldbookIds?: string[];
  backgroundEnabled: boolean;
  bubbleOpacity: number;
  /**
   * @deprecated Legacy short/normal/long setting kept for old imports only.
   */
  replyLengthPreset?: ReplyLengthPreset | null;
};

/** Per-novel-session toggles for optional core-memory blocks (P2). */
export type NovelInjectionToggles = {
  systemPrompt: boolean;
  writingStyle: boolean;
  gameRules: boolean;
  /** Inject protagonist and character-card details into the writing context. */
  characterCards: boolean;
  /** Inject world setting, lore cards, and global worldbook matches. */
  worldCards: boolean;
};

export type NovelConversation = {
  id: string;
  novelId: string;
  title: string;
  memory: string;
  /** Accumulated long-term story summary (8-5-1 top tier). */
  longTermMemory: string;
  /** Hidden summary supplied only to Direct / Character agents. */
  agentSummary?: string;
  /** Mid-term (过往) memory entries; cleared after merge into long-term. */
  midTermMemories: string[];
  /** Recent short-term (近期) memory entries; cleared after merge into mid-term. */
  shortTermMemories: string[];
  /** Derived memories require regeneration after their source chapter changes. */
  memoryStale?: boolean;
  lastMessageAt: ISODateString;
  /** Up to 4 next-route suggestions parsed from the latest assistant reply (when novel.autoSuggestRoutes). */
  suggestedRoutes?: string[];
  /** @deprecated Routes come from the main reply; kept for session IO compatibility. */
  isSuggestingRoutes?: boolean;
  /** Which optional core blocks to inject this session (default all on). */
  injectionToggles?: NovelInjectionToggles;
  /** Last failed auto memory-compress reason (cleared on success). */
  lastMemoryError?: string;
  /**
   * Assistant message id that produced the latest short-term memory entry.
   * Used to roll back that entry when regenerating / resubmitting the same turn.
   */
  lastShortTermMemoryMessageId?: string;
  /** Assistant message id that produced the latest hidden agent summary. */
  lastAgentSummaryMessageId?: string;
  /** Summary value from before the latest summarized turn, for regeneration rollback. */
  lastAgentSummarySnapshot?: string;
  /**
   * Assistant message id that last overwrote character 本幕草稿.
   * Paired with lastExperienceDraftSnapshot for regenerate rollback.
   */
  lastExperienceDraftMessageId?: string;
  /**
   * Pre-turn experienceDraft values for dossiers touched by the last post-turn update.
   * Keyed by dossier id; empty string means the draft was empty before that turn.
   */
  lastExperienceDraftSnapshot?: Record<string, string>;
  /** recentSceneDossierIds before the last post-turn experience update. */
  lastExperienceDraftRecentIdsSnapshot?: string[];
  /**
   * Dossier ids mentioned during the current scene (knowledge base only).
   * Cleared when the scene ends (keyword or manual「本幕结束」).
   */
  recentSceneDossierIds?: string[];
  /**
   * Optional Re:0-style meta knowledge carried when loading a memory point with echo.
   * Injected as【回归残响】; not shared across novels; cleared on plain load.
   */
  regressionEcho?: string;
  /**
   * Current chapter title auto-detected from user input (e.g.「第5章：远征军出发」).
   * Injected into the system prompt so the model stays on the right chapter.
   */
  currentChapter?: string;
  /**
   * When false: skip 8-5-1 memory compress & memory injection entirely.
   * Default true. Users can toggle off for extras / non-canon side stories.
   */
  memorySystemEnabled?: boolean;
  /** Runtime-only state for the active generation request. */
  activeRequestId?: string;
  requestStatus?: 'idle' | 'streaming' | 'cancelling' | 'error';
  requestCommitStatus?: 'idle' | 'pending' | 'committed' | 'commit_failed';
  lastCommitError?: string;
  /** Current stage of an optional multi-agent collaboration run. */
  agentStage?: NovelAgentStage;
  /** Latest planner hand-off, kept for transparency and troubleshooting. */
  lastDirectPlan?: NovelDirectPlan;
  /** Non-fatal planner failure; Narrator may continue without the hand-off. */
  lastDirectAgentError?: string;
  /** Latest character-role brief, kept for transparency and troubleshooting. */
  lastCharacterBrief?: NovelCharacterBrief;
  /** Non-fatal character-agent failure; Narrator may continue without the brief. */
  lastCharacterAgentError?: string;
  /** Latest Editor review, kept for transparency and troubleshooting. */
  lastEditorReview?: NovelEditorReview;
  /** Non-fatal Editor failure; the original Narrator draft remains usable. */
  lastEditorAgentError?: string;
  contextStateVersion?: number;
  contextManifest?: {
    budgetTokens: number;
    estimatedTokens: number;
    selected: string[];
    clipped: string[];
    staleExcluded: string[];
  };
  lastRequestError?: string;
} & SessionCustomConfig &
  EntityTimestamps;

/**
 * Hard memory-point snapshot for a novel.
 * World/cast settings stay on Novel; chat progress + per-line memory live here.
 */
export type NovelSaveSlot = {
  id: string;
  /** Version 1 snapshots contain the complete conversation, including empty starts. */
  snapshotVersion?: 1;
  worldId?: string;
  worldChapter?: number;
  name: string;
  createdAt: ISODateString;
  updatedAt: ISODateString;
  messages: Message[];
  memory: string;
  longTermMemory: string;
  /** Hidden Direct / Character context snapshot. */
  agentSummary?: string;
  midTermMemories: string[];
  shortTermMemories: string[];
  memoryStale?: boolean;
  lastMessageAt: ISODateString;
  title: string;
  suggestedRoutes?: string[];
  injectionToggles?: NovelInjectionToggles;
  lastShortTermMemoryMessageId?: string;
  lastAgentSummaryMessageId?: string;
  lastAgentSummarySnapshot?: string;
  /** Mirrors NovelConversation — regenerate rollback for 本幕草稿. */
  lastExperienceDraftMessageId?: string;
  lastExperienceDraftSnapshot?: Record<string, string>;
  lastExperienceDraftRecentIdsSnapshot?: string[];
  /** Scene-scoped recent dossiers (mirrors NovelConversation). */
  recentSceneDossierIds?: string[];
  /** Frozen echo if this checkpoint was saved while an echo was active. */
  regressionEcho?: string;
  /** Mirrors NovelConversation — current chapter for prompt injection. */
  currentChapter?: string;
  /** Mirrors NovelConversation — memory system on/off flag. */
  memorySystemEnabled?: boolean;
} & SessionCustomConfig;

/** Per-novel memory-point book: live line + frozen checkpoints + one-step undo. */
export type NovelSlotBook = {
  activeSlotId: string;
  slots: NovelSaveSlot[];
  /** Snapshot of the live line taken before the last load; enables one-step 撤销读取. */
  previousSnapshot: NovelSaveSlot | null;
};

