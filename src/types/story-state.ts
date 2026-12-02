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
import type { NovelCastCharacterPrivacy } from './provider';

export type NovelAnalysisStatus =
  | 'idle'
  | 'running'
  | 'paused'
  | 'failed'
  | 'complete';

/** 世界规则 / 不可违反正史条目。 */
export type NovelWorldFact = {
  id: string;
  /** 规则名，如「灵气复苏后地球灵气浓度」/「主角身世」. */
  subject: string;
  /** 规则内容（正史陈述）。 */
  content: string;
  /** 该正史不可被违反（硬规则）。 */
  canon: boolean;
  /** 规则来源章节号（0 = 全书性设定）。 */
  sourceChapter: number;
  /** 规则成立起止章节（null = 至今仍有效）。 */
  validFromChapter: number;
  validUntilChapter?: number;
  sourceEventIds?: string[];
  stateVersion?: number;
  confidence?: number;
  locked?: boolean;
  stale?: boolean;
};

/** 人物档案（StoryState 人物层）。 */
export type NovelStoryCharacter = {
  id: string;
  canonicalId?: string;
  aliases?: string[];
  lockedByUser?: boolean;
  name: string;
  /** 主角 / 配角 / 反派 / 关键龙套 … */
  role: string;
  /** 外貌 / 性格 / 出身 等静态档案（合并摘要，兼容旧数据与下游）。 */
  profile: string;
  /** 外貌（状态分析结构化提取或全文检索增强）。 */
  appearance?: string;
  /** 性格。 */
  personality?: string;
  /** 说话方式。 */
  speechStyle?: string;
  /** 出身 / 背景。 */
  background?: string;
  /** 动机。 */
  motivation?: string;
  /** 阵营 / 所属。 */
  affiliation?: string;
  /** 仅 NSFW 模式下生成 / 展示（复用大详情页角色卡的隐私词条结构）。 */
  privacy?: NovelCastCharacterPrivacy;
  /** 原文证据片段（状态分析提取或全文检索增强命中）。 */
  evidence?: string[];
  /** 用户预写 SFW 内容（检索种子；不被 LLM 覆盖）。 */
  sfwSeed?: string;
  sourceEventIds?: string[];
  stateVersion?: number;
  confidence?: number;
  locked?: boolean;
  stale?: boolean;
  /** 用户预写 NSFW 内容（检索种子；不被 LLM 覆盖）。 */
  nsfwSeed?: string;
};

/** 人物当前状态（可随时间推进变化）。 */
export type NovelCharacterState = {
  characterId: string;
  displayName?: string;
  identity?: string;
  age?: string;
  appearance?: string;
  personality?: string;
  /** Author-edited text for this person's runtime input only. */
  inputOverride?: string;
  /** 当前状态一句话（如「重伤，失去内丹」）。 */
  currentState: string;
  /** 当前目标。 */
  goal: string;
  /** 动机。 */
  motive: string;
  /** 说话方式（腔调/口头禅）。 */
  speakingStyle: string;
  /** 该角色当前知道 / 不知道的信息（信息边界）。 */
  knows: string[];
  unknown: string[];
  /** 状态成立章节。 */
  atChapter: number;
  sourceEventIds?: string[];
  stateVersion?: number;
  confidence?: number;
  locked?: boolean;
  stale?: boolean;
};

/** Shared scene context; never copied into every person's state. */
export type NovelSceneState = {
  summary: string;
  participantIds: string[];
  sourceTurnId?: string;
  updatedAt: ISODateString;
};

/** 人物关系及其变化。 */
export type NovelCharacterRelationship = {
  id: string;
  fromCharacter: string;
  toCharacter: string;
  /** 关系标签（师徒 / 宿敌 / 恋人 …）。 */
  relation: string;
  /** 关系强度或变化描述。 */
  description: string;
  atChapter: number;
  sourceEventIds?: string[];
  stateVersion?: number;
  confidence?: number;
  locked?: boolean;
  stale?: boolean;
  /** Author-removed edge; suppresses the matching initial-card relationship. */
  deleted?: boolean;
};

export type NovelCharacterRuntimeInput = {
  state: Partial<NovelCharacterState>;
  relationships?: NovelCharacterRelationship[];
};

/** 时间线 / 地点 / 组织 / 物品 / 资源变化事件。 */
export type NovelTimelineEvent = {
  id: string;
  /** Stable entity identity for location/faction/item subjects across renames. */
  canonicalId?: string;
  aliases?: string[];
  lockedByUser?: boolean;
  /** 事件类型：timeline | location | faction | item | resource. */
  type: 'timeline' | 'location' | 'faction' | 'item' | 'resource';
  chapter: number;
  subject: string;
  event: string;
  sourceEventIds?: string[];
  stateVersion?: number;
  confidence?: number;
  locked?: boolean;
  stale?: boolean;
};

/** 主线 / 支线 / 情感弧。 */
export type NovelPlotThread = {
  id: string;
  title: string;
  kind: 'main' | 'sub' | 'arc';
  description: string;
  /** 当前推进状态。 */
  progress: string;
  startChapter: number;
  sourceEventIds?: string[];
  stateVersion?: number;
  confidence?: number;
  locked?: boolean;
  stale?: boolean;
};

/** 伏笔状态机（InkOS hook 思想：推进/延迟/回收）。 */
export type NovelHookStatus = 'open' | 'progressing' | 'deferred' | 'resolved';

/** 伏笔台账条目。 */
export type NovelHook = {
  id: string;
  /** 触发关键词，如「玉佩」/「城主府的旧账」。 */
  keyword: string;
  /** 伏笔描述。 */
  description: string;
  /** 伏笔类型：mystery / promise / threat / setup / character / world … */
  type: string;
  status: NovelHookStatus;
  /** 埋设章节。 */
  startChapter: number;
  /** 最近一次推进章节（回收前持续更新）。 */
  lastAdvancedChapter: number;
  /** 预期回收方式。 */
  expectedPayoff: string;
  /** 重要性。 */
  importance: 'minor' | 'major' | 'core';
  /** 依赖的其他伏笔 id。 */
  dependsOn: string[];
  /** 原文证据片段。 */
  supportingEvidence: string[];
  /** 回收章节（status=resolved 时有值）。 */
  resolvedChapter?: number;
  /** 逾期章节阈值。 */
  dueAfterChapter?: number;
  note: string;
  sourceEventIds?: string[];
  stateVersion?: number;
  confidence?: number;
  locked?: boolean;
  stale?: boolean;
};

/** 每章摘要行。 */
export type NovelChapterSummaryRow = {
  chapter: number;
  title: string;
  /** 关键事件。 */
  events: string;
  /** 章末状态（人物/局势落点）。 */
  stateChanges: string;
  /** 本章伏笔活动。 */
  hookActivity: string;
  /** 情绪/基调。 */
  mood: string;
  sourceEventIds?: string[];
  stateVersion?: number;
  confidence?: number;
  locked?: boolean;
  stale?: boolean;
};

/** 文风画像。 */
export type NovelStyleProfile = {
  /** 叙事视角（第一/第三，全知/限知）。 */
  pointOfView: string;
  /** 句长特征。 */
  sentenceLength: string;
  /** 对话比例描述。 */
  dialogueRatio: string;
  /** 节奏（快/慢、场景切换密度）。 */
  pacing: string;
  /** 语言风格特征。 */
  languageFeatures: string;
};

/** 分析 checkpoint（可恢复断点）。 */
export type NovelAnalysisCheckpoint = {
  /** 已完成分析的章节号。 */
  chapter: number;
  /** 该章内容指纹，用于检测章节变化。 */
  fingerprint: string;
  createdAt: ISODateString;
};

/** StoryState 分析产物整体。 */
export type NovelStoryAnalysis = {
  /** 状态版本号：每次确认章节 / 章节失效 +1。 */
  stateVersion: number;
  /** Canon source revision; distinct from projection/extractor stateVersion. */
  canonRevision?: number;
  /** 已分析到的章节号（0 = 未分析）。 */
  lastAnalyzedChapter: number;
  manifest: {
    schemaVersion: 1;
    status: NovelAnalysisStatus;
    progress: number;
    totalChapters: number;
    lastError?: string;
    updatedAt: ISODateString;
  };
  worldFacts: NovelWorldFact[];
  characters: NovelStoryCharacter[];
  characterStates: NovelCharacterState[];
  relationships: NovelCharacterRelationship[];
  timeline: NovelTimelineEvent[];
  plotThreads: NovelPlotThread[];
  hooks: NovelHook[];
  chapterSummaries: NovelChapterSummaryRow[];
  layeredSummaries?: {
    scenes: { id: string; fromChapter: number; toChapter: number; summary: string; stateVersion: number }[];
    volumes: { id: string; fromChapter: number; toChapter: number; summary: string; stateVersion: number }[];
    book: { summary: string; throughChapter: number; stateVersion: number };
  };
  styleProfile: NovelStyleProfile;
  checkpoint?: NovelAnalysisCheckpoint;
};

export type NovelStoryFactProjection = {
  id: string;
  factType: string;
  subjectId: string | null;
  contentJson: string;
  sourceEventId: string;
  stateVersion: number;
  confidence: number;
  locked: boolean;
  stale: boolean;
};
