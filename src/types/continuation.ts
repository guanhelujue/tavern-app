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
import type { NovelChapter, NovelChapterPlanning } from './chapter';
import type { NovelStoryAnalysis } from './story-state';

export type NovelRouteRisk = {
  kind: 'continuity' | 'causality' | 'character';
  description: string;
};

/** 候选路线（非正史，未选中前不改正文）。 */
export type NovelForecastRoute = {
  routeId: string;
  /** 路线名称。 */
  title: string;
  /** 核心前提。 */
  premise: string;
  /** 未来若干章剧情节拍（相对分歧章）。 */
  beats: { chapter: number; summary: string }[];
  /** 主要人物关键决定。 */
  characterDecisions: { character: string; decision: string }[];
  /** 将推进 / 回收的伏笔。 */
  hookAdvance: string[];
  /** 人物 / 关系 / 世界状态预计变化。 */
  projectedChanges: {
    characters: string[];
    relationships: string[];
    world: string[];
  };
  risks: NovelRouteRisk[];
  /** 与用户意图匹配分数 0-100。 */
  intentScore: number;
  intentRationale: string;
  /** 结局路线：主要人物弧与核心伏笔如何收束。 */
  endingNote?: string;
};

/** 一次路线推演产物。 */
export type NovelForecast = {
  forecastId: string;
  /** continue = 断更续写；ending = 结局重写。 */
  mode: 'continue' | 'ending';
  /** 分歧章节号（continue 模式 = 最后一章；ending = 用户选择）。 */
  divergenceChapter: number;
  /** 推演所依据的 stateVersion。 */
  stateVersion: number;
  /** 本次推演所用定稿章节的内容指纹，旧记录可能涵盖全书。 */
  fingerprint: string;
  status: 'active' | 'stale';
  /** 用户指导输入。 */
  userGuide: {
    endingPreference: string;
    targetLength: string;
    mustKeep: string;
    mustAvoid: string;
  };
  routes: NovelForecastRoute[];
  createdAt: ISODateString;
};

/** 用户选中的路线计划（仍非正史，仅计划）。 */
export type NovelContinuationPlan = {
  planId: string;
  forecastId: string;
  routeId: string;
  mode: 'continue' | 'ending';
  /** 计划所依据的 stateVersion。 */
  stateVersion: number;
  status: 'active' | 'stale';
  createdAt: ISODateString;
};

/** 结局重写分支：从分歧章开始保留原文、在独立分支生成新内容。 */
export type NovelContinuationBranch = {
  branchId: string;
  kind: 'ending' | 'alternate';
  /** 分歧章节号（该章及之前保留原文）。 */
  divergenceChapter: number;
  /** 分支基于的 stateVersion。 */
  stateVersion: number;
  status: 'active' | 'merged' | 'discarded' | 'stale';
  title: string;
  summary: string;
  chapters: NovelChapter[];
  createdAt: ISODateString;
  updatedAt: ISODateString;
};

/** 耗时任务记录（可取消 / 重试 / 恢复）。 */
export type LoreSelectionRecord = { id: string; name: string; included: boolean; reason: string };

export type NovelGenerationJob = {
  loreSelection?: LoreSelectionRecord[];
  jobId: string;
  /** analyze and batch identify historical jobs in older saved data. */
  kind: 'analyze' | 'forecast' | 'write' | 'batch' | 'outline' | 'extract' | 'extract-style' | 'enrich';
  mode: 'continue' | 'ending';
  status: 'queued' | 'running' | 'paused' | 'completed' | 'failed' | 'cancelled';
  /** 进度 0-1。 */
  progress: number;
  currentStep: string;
  lastError?: string;
  /** 恢复 checkpoint（analyze 任务记录已分析章节）。 */
  resumeAt?: number;
  chapterIndex?: number;
  /** Legacy batch endpoint, or an explicitly selected chapter. */
  targetChapterIndex?: number;
  /** Persist the current chapter's requested length across pause/resume. */
  targetWords?: number;
  chapterId?: string;
  segmentIndex?: number;
  totalSegments?: number;
  promptFingerprint?: string;
  accumulatedContent?: string;
  /** Accepted prefix before this manual writing round; supports undo without touching earlier rounds. */
  roundStartContent?: string;
  /** Explicit request to work toward this chapter's ending, never permission to finalize it. */
  finishChapter?: boolean;
  /** An interrupted response needs another manual continuation, rather than review alone. */
  draftNeedsContinuation?: boolean;
  /** Derived from accumulatedContent, invalidated when the author edits that body. */
  writingProgress?: {
    summary: string;
    remaining: string;
    chapterComplete: boolean;
    evidence: string;
  };
  retryCount?: number;
  contextTokens?: number;
  userInstruction?: string;
  chapterPlanning?: NovelChapterPlanning;
  planId?: string;
  branchId?: string;
  startedAt: ISODateString;
  updatedAt: ISODateString;
  completedAt?: ISODateString;
  modelId?: string;
  promptTokens?: number;
  completionTokens?: number;
  /** Internal chapter beat plan; never shown as an author-facing form. */
  draftSteps?: NovelChapterDraftStep[];
  /** Zero-based step currently being written. */
  draftStepIndex?: number;
  /** Attempts spent on the current step without completing it. */
  draftStepAttempts?: number;
  /** A streamed/finished scene still needs semantic review before advancing. */
  draftPendingReview?: boolean;
  draftRemaining?: string;
  durationMs?: number;
};

/** A bounded story unit used to draft a long chapter without forcing fixed thirds. */
export type NovelChapterDraftStep = {
  id: string;
  goal: string;
  endingState: string;
  targetWords: number;
};

/** 确认后正史快照，支持回滚。 */
export type NovelStorySnapshot = {
  snapshotId: string;
  label: string;
  stateVersion: number;
  canonRevision?: number;
  chapters: NovelChapter[];
  analysis: NovelStoryAnalysis;
  createdAt: ISODateString;
};

/** 重写审查问题（8 维）。 */
export type NovelRewriteAuditIssue = {
  id: string;
  /** critical / warning / info。 */
  severity: 'critical' | 'warning' | 'info';
  /** ooc / timeline / world / info / hook / plot / pacing / drift。 */
  category: string;
  description: string;
  /** 对应原文证据。 */
  evidence: string;
  suggestion: string;
  /** local = 可自动修复；structural = 涉及情节/人物决定/结局方向，需用户确认。 */
  repairScope: 'local' | 'structural';
};

/** 一次重写审查结果。 */
export type NovelRewriteAudit = {
  auditId: string;
  chapterId: string;
  chapterIndex: number;
  issues: NovelRewriteAuditIssue[];
  /** 0-100。 */
  score: number;
  passed: boolean;
  createdAt: ISODateString;
  modelId?: string;
  sourceFingerprint?: string;
  stale?: boolean;
};
