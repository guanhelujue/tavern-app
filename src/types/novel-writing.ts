/* eslint-disable @typescript-eslint/no-unused-vars */
import type { ContentBanFlags } from '@/constants/content-bans';
import type { ContentScalePreset } from '@/constants/content-scale';
import type { NovelLoreCollection, NovelLoreTypeId } from '@/constants/novel-lore';
import type { NovelMapRecord } from '@/types/novel-map';
import type { ReplyLengthPreset } from '@/constants/reply-length';
import type { ModelCapability } from '@/constants/provider-capabilities';
import type { CharacterAiSummary, CharacterDossierV2 } from '@/types/character-dossier-v2';
import type { CharacterFilingState } from './character-filing';
import type { ISODateString } from './session';

export type NovelVolumeChapter = {
  index: number;
  title: string;
  goal: string;
  /** Approximate chapter length chosen during planning; independent of request size. */
  targetWords?: number;
  /** Explicit narrative scene boundary emitted by the outline planner. */
  sceneEnd?: boolean;
  /** Optional author-facing character movement for this chapter. */
  characterChange?: string;
  /** Optional clue or foreshadowing boundary for this chapter. */
  foreshadowing?: string;
  /** Optional handoff/hook into the next chapter. */
  endingHook?: string;
};

/** Lifecycle state for a user-built outline volume. */
export type NovelOutlineVolumeStatus = 'draft' | 'generating' | 'ready' | 'failed';

/** The bounded context handed from one volume to the next. */
export type NovelOutlineVolumeHandoff = {
  incoming?: string;
  outgoing?: string;
  unresolvedThreads?: string[];
};

/** Volume-level plan produced by the AI outline generator. */
export type NovelVolumePlan = {
  id: string;
  title: string;
  summary: string;
  /** Optional author-defined cadence/tone for this volume. */
  tone?: string;
  /** Optional boundary for clues revealed in this volume. */
  foreshadowing?: string;
  chapters: NovelVolumeChapter[];
  /** User-configured target for this volume; absent on legacy outlines. */
  plannedChapterCount?: number;
  /** User-configured target for each chapter in this volume. */
  wordsPerChapter?: number;
  /** Draft/ready state is persisted so each volume can be edited independently. */
  status?: NovelOutlineVolumeStatus;
  /** Bounded continuity packet for the adjacent volume. */
  handoff?: NovelOutlineVolumeHandoff;
  /** Last generation error for this volume, without invalidating other volumes. */
  generationError?: string;
};

/** Whole-book outline / volume plan (Phase D planning asset). */
export type NovelOutline = {
  summary: string;
  volumes: NovelVolumePlan[];
  /** Chapters that are planned before a volume is assigned. Legacy outlines omit this field. */
  chapters?: NovelVolumeChapter[];
  /** Stable first chapter index for this outline, preserved when volumes are removed. */
  baseChapterIndex?: number;
  updatedAt: ISODateString;
};

/**
 * A typed change proposed against an outline.  Proposals are intentionally
 * narrower than a full-outline replacement so the accept step can validate
 * exactly what the model is allowed to touch.
 */
export type NovelOutlinePatch =
  | {
      op: 'replace_outline';
      outline: NovelOutline;
      beforeHash: string;
    }
  | {
      op: 'update_volume';
      volumeId: string;
      volume: NovelVolumePlan;
      beforeHash: string;
    }
  | {
      op: 'append_volumes';
      volumes: NovelVolumePlan[];
      beforeHash: string;
    }
  | {
      /** Append-only proposal: existing chapters must remain byte-for-byte unchanged. */
      op: 'append_chapters';
      volumeId?: string;
      chapters: NovelVolumeChapter[];
      beforeHash: string;
    }
  | {
      /** Scoped revision proposal: only the listed chapter indexes may change. */
      op: 'update_selected_chapters';
      volumeId?: string;
      chapterIndexes: number[];
      chapters: NovelVolumeChapter[];
      beforeHash: string;
    }
  | {
      /** Reorder-only proposal: content is preserved; only the chapter order changes. */
      op: 'reorder_chapters';
      volumeId?: string;
      chapterIndexes: number[];
      beforeHash: string;
    };

export type NovelOutlineProposalStatus =
  | 'pending'
  | 'accepted'
  | 'rejected'
  | 'conflicted'
  | 'failed';

/** A model suggestion kept separate from the canonical outline. */
export type NovelOutlineProposal = {
  id: string;
  /** Current outlines use `novel`; old scope identifiers may occur in backups. */
  scopeId: string;
  operation: 'create' | 'append' | 'revise' | 'reshape' | 'reorder';
  prompt: string;
  baseHash: string;
  baseVersionId?: string;
  patch: NovelOutlinePatch;
  status: NovelOutlineProposalStatus;
  error?: string;
  modelId?: string;
  tokens?: number;
  createdAt: ISODateString;
  updatedAt: ISODateString;
};

export type SaveNovelOutlineProposalInput = {
  scopeId?: string;
  operation: NovelOutlineProposal['operation'];
  prompt: string;
  candidateOutline: NovelOutline;
  targetVolumeId?: string;
  /** Required for scoped revision proposals; prevents unrelated chapters being touched. */
  targetChapterIndexes?: number[];
  appendVolumes?: boolean;
  modelId?: string;
  tokens?: number;
};

/** Immutable snapshot used for outline history and rollback UI. */
export type NovelOutlineVersion = {
  id: string;
  scopeId: string;
  outline: NovelOutline;
  source: 'manual' | 'ai_accept' | 'restore';
  reason?: string;
  proposalId?: string;
  createdAt: ISODateString;
};

/**
 * The unified story blueprint used by the guided creation flow.
 *
 * These are orthogonal dimensions rather than mutually exclusive genres:
 * - structure describes how the story is organized;
 * - entry describes how the protagonist reaches another world (if any);
 * - drive describes the feedback the outline should keep delivering.
 */
export type NovelNarrativeStructure = 'single_world' | 'multi_world';
export type NovelWorldEntry = 'none' | 'system_task' | 'breakthrough' | 'book_transmigration';
export type NovelProgressionFocus = 'power' | 'relationship' | 'mystery' | 'mixed';

export type NovelNarrativeProfile = {
  structure: NovelNarrativeStructure;
  entry: NovelWorldEntry;
  focus: NovelProgressionFocus;
  /** Whether the author expects an existing/original plot baseline. */
  knownPlot: boolean;
};

/** Stable story-level material compiled from the four-question workshop. */
export type NovelCreationBlueprint = {
  profile: NovelNarrativeProfile;
  storyCore: {
    title: string;
    brief: string;
    premise: string;
    theme: string;
    ending: string;
    plannedChapters: number;
    firstChapterGoal: string;
    worldName: string;
    worldEra: string;
    gameRules: string;
  };
  /** Only the protagonist's story-level anchor; detailed identity belongs to cast cards. */
  protagonistCore: {
    /** Optional explicit name carried from the creation workshop. */
    name?: string;
    /** Optional explicit gender carried from the creation workshop. */
    gender?: string;
    identity: string;
    goal: string;
  };
  /** Optional planning material filled in later from the world-outline editor. */
  planning?: {
    obstacle: string;
    stakes: string;
    engine: string;
    arcs: string[];
    openThreads: string[];
  };
  /** Original creation metadata retained for imported blueprints. */
  runtimeSeed?: {
    systemName: string;
    globalRules: string;
    worldSeed: string;
    mission: string;
    entryScene: string;
    originalPlot: {
      premise: string;
      knownToProtagonist: string;
      originalEnding: string;
    };
  };
  /** Compiled stable prompt shown for confirmation and injected into Narrator. */
  foundationPrompt: string;
};

/** The author-owned brief captured before a workbench novel is written. */
export type NovelProjectBrief = {
  premise: string;
  theme: string;
  protagonistArc: string;
  ending: string;
  plannedChapters: number;
  firstChapterGoal: string;
};

/** Runtime stage shown while the Direct → Character → Narrator pipeline runs. */
export type NovelAgentStage =
  | 'memory-context'
  | 'collaboration'
  | 'direct'
  | 'character'
  | 'narrator'
  | 'editor'
  | 'repair'
  | 'memory';

/** Compact, structured hand-off from the Direct planner to the Narrator. */
export type NovelDirectPlan = {
  objective: string;
  scene: string;
  participants: string[];
  beats: string[];
  constraints: string[];
  endingHook: string;
};

/** Structured acting brief handed from Character to Narrator for one turn. */
export type NovelCharacterBrief = {
  activeCharacterIds: string[];
  characters: {
    characterId?: string;
    name: string;
    objective: string;
    emotionalState: string;
    behavior: string;
    voice: string;
    relationshipChanges: string[];
  }[];
  continuityWarnings: string[];
};

/** Structured post-draft review from Editor. Editor never becomes canon by itself. */
export type NovelEditorReview = {
  approved: boolean;
  severity: 'none' | 'minor' | 'major';
  issues: string[];
  revisionInstructions: string;
};

/** Dialogue sample for a named character (voice injection). */
export type NovelDialogueSample = {
  characterName: string;
  sample: string;
};

/** Writing-style feature extracted from existing prose (togglable asset). */
export type NovelStyleFeature = {
  id: string;
  name: string;
  description: string;
  enabled: boolean;
};

/** Per-task token/call statistics for the continuation pipeline. */
export type NovelTaskUsage = {
  calls: number;
  tokens: number;
};

export type NovelContinuationStats = Record<string, NovelTaskUsage>;

/** Continuation pipeline settings (Phase B lookback / Phase C gates / Phase D toggles). */
export type NovelContinuationSettings = {
  /** Maximum characters of prior canon prose used for scene continuity when starting a chapter. */
  recentProseChars?: number;
  /** How many recent full chapter bodies are injected; 0 = summaries/state only. */
  lookbackChapters: number;
  /** Target length for one requested prose reply. */
  targetWords: number;
  /** Planning estimate for a whole chapter; older projects shared targetWords. */
  outlineWordsPerChapter?: number;
  /** Auto-run rule audit + fact-check after generating a chapter. */
  autoAudit: boolean;
  /** Auto-track foreshadowings while generating chapters. */
  autoForeshadowingTrack: boolean;
  /** Apply anti-AI rules to generated prose. */
  useAntiAiRules: boolean;
  /** Prompt the model to plant/fulfill hooks each chapter. */
  useOutline: boolean;
  /** Word length for per-char style feature pool injection. */
  maxContextChars: number;
};

/** Versioned backup of a chapter for one-step rollback. */
export type NovelChapterBackup = {
  id: string;
  chapterId: string;
  title: string;
  content: string;
  /** Optional for backups created before chapter metadata was included. */
  summary?: string;
  goal?: string;
  createdAt: ISODateString;
};

