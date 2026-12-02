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

export type NovelCastRelation = {
  id: string;
  /** Counterpart name — may invent off-cast people (室友陈砚 / 父亲xxx); need not exist in cast. */
  targetName: string;
  /** Optional link when the counterpart already has a cast card. */
  targetCastId?: string;
  /** Short label, e.g. 青梅竹马 / 宿敌 / 师生. */
  label: string;
  /** One-line status, e.g. 已决裂但仍互相牵挂. */
  note?: string;
  /** manual = user; ai = future leap / scene-end upsert. */
  source?: 'manual' | 'ai';
  updatedAt?: number;
};

/** Human-only character side story. Never injected into novel generation. */
export type NovelCharacterBiography = {
  id: string;
  title: string;
  /** The author's one-off request that produced this piece. */
  request: string;
  content: string;
  createdAt: string;
  updatedAt: string;
};

export type NovelCharacterArcPlan = {
  characterId: string;
  startingPoint: string;
  stageGoal: string;
  keyTurn: string;
  progress: string;
  nextMove: string;
  status: 'planned' | 'active' | 'completed' | 'paused';
  updatedAt: string;
};

/** Author-owned organization and arc planning; separate from permanent cards and AI story state. */
export type NovelCharacterWorkspace = {
  version: 1;
  tagsByCharacterId: Record<string, string[]>;
  arcs: NovelCharacterArcPlan[];
};

export type NovelCastCharacter = {
  id: string;
  name: string;
  /** Alternate names/titles used to retrieve this character from recent text. */
  aliases?: string[];
  profession: string;
  age: string;
  gender: string;
  /** 身高 */
  height: string;
  /** 体重 */
  weight: string;
  /** 出生地 / 籍贯 */
  birthplace?: string;
  /** 阵营 / 所属（门派、势力、组织等） */
  affiliation?: string;
  appearance: string;
  personality: string;
  speechStyle: string;
  background: string;
  /** When true, always injected as【主角】; may have multiple (e.g. 男女主). */
  isProtagonist?: boolean;
  /** Archive grouping, independent of the character's protagonist identity. */
  contextMode?: 'resident' | 'onDemand';
  /** Optional volume associations; the character remains a single shared record. */
  relatedVolumeIds?: string[];
  /** When true, this character was auto-extracted from an AI reply (not manually created). */
  generatedFromReply?: boolean;
  /** 当该角色是通过「根据文本生成配角」创建时，记录其来源章节（如 "第一章"）。 */
  sourceChapter?: string;
  /** Core motive — mainly for protagonists; optional for supporting cast. */
  motive?: string;
  /** @deprecated Removed from the dossier UI / injection; kept for persist compat. */
  habits?: string;
  strengths?: string;
  weaknesses?: string;
  /** @deprecated Removed from the dossier UI / injection; kept for persist compat. */
  secrets?: string;
  /** @deprecated Removed from the dossier UI / injection; kept for persist compat. */
  notes?: string;
  /**
   * Key relationships (A→B). Not mirrored bidirectionally.
   * Injected with this card; future scene-end AI may upsert leaps here.
   */
  relations?: NovelCastRelation[];
  /** Optional portrait / card photo (casefile PHOTO slot, etc.). */
  portraitUri?: string;
  /** Normalized midpoint of both eyes, detected once when a portrait is selected. */
  portraitFocus?: {
    eyeX: number;
    eyeY: number;
    confidence?: number;
    detector?: 'mlkit' | 'opencv';
  };
  /** Legacy private dossier fields, retained for existing cards. */
  privacy?: NovelCastCharacterPrivacy;
  /** Structured data backing the paper-dossier editor. */
  dossierV2?: CharacterDossierV2;
  /** Compact stable anchors for prompt injection; exact facts are rebuilt from the dossier. */
  aiSummary?: CharacterAiSummary;
  /** Editor-only hydration field; persisted separately and never sent to writing models. */
  biographies?: NovelCharacterBiography[];
};

/**
 * Per-novel character knowledge entry (worldbook-style).
 * Injected only when a trigger key is mentioned in recent messages.
 */
export type NovelCharacterDossier = {
  id: string;
  /** Optional link back to cast card in world-building. */
  castId?: string;
  name: string;
  /**
   * Extra trigger aliases (besides `name`).
   * Matched like worldbook keys against recent chat text.
   */
  aliases: string[];
  /** Character setting text injected when a key matches. */
  content: string;
  /**
   * 定稿经历 — short one-liner finalized when a scene ends.
   * Injected via worldbook-style dossier injection when present.
   * Not filled by cast AI generate. Users may still edit manually.
   */
  experience: string;
  /**
   * 本幕草稿 — working notes for the current scene.
   * Updated during the scene when the character is mentioned.
   * NEVER injected into prompts. Cleared/reset on scene end.
   */
  experienceDraft: string;
  enabled: boolean;
  /** True when chapter edits may have invalidated this derived knowledge. */
  stale?: boolean;
  sourceEventIds?: string[];
  stateVersion?: number;
  confidence?: number;
  locked?: boolean;
  updatedAt: ISODateString;
};

/**
 * Per-novel non-character lore / settings entry (worldbook-style).
 * Injected only when name or aliases appear in recent messages.
 * Display-only list UI — no character dossier.
 */
export type NovelLoreEntry = {
  id: string;
  type: NovelLoreTypeId;
  /** Display-only atlas volume. Prompt matching still uses semantic `type`. */
  collectionId?: string;
  name: string;
  /** Extra trigger aliases (besides `name`). */
  aliases: string[];
  activationMode?: 'keyword' | 'constant' | 'reference';
  priority?: number;
  /** Complete author-facing lore dossier. */
  content: string;
  aiSummary?: { text: string; sourceHash: string };
  /** Last background summary error; retained for diagnosis without blocking matching. */
  summaryError?: string;
  /** Author's original brief and the set of entries adopted together. */
  expansionOrigin?: { batchId: string; brief: string };
  enabled: boolean;
  /** True when chapter edits may have invalidated this derived knowledge. */
  stale?: boolean;
  sourceEventIds?: string[];
  stateVersion?: number;
  confidence?: number;
  locked?: boolean;
  provenance?: unknown;
  updatedAt: ISODateString;
};

/** One person/place node on a knowledge-base relation graph (demo). */
export type NovelRelationGraphNode = {
  id: string;
  name: string;
  /** Optional link to cast card. */
  castId?: string;
  /**
   * Display role on non-main graphs.
   * person = cast; place = 地域层级; faction = 势力节点。
   */
  nodeKind?: 'person' | 'place' | 'faction';
  x: number;
  y: number;
  sourceEventIds?: string[];
  stateVersion?: number;
  confidence?: number;
  locked?: boolean;
  stale?: boolean;
};

/** Undirected bond: both ends share the same short label (室友 / 父子 / 债务…). */
export type NovelRelationGraphEdge = {
  id: string;
  fromId: string;
  toId: string;
  label: string;
  note?: string;
  sourceEventIds?: string[];
  stateVersion?: number;
  confidence?: number;
  locked?: boolean;
  stale?: boolean;
};

/**
 * main = 人际主图（角色生成/同步写入）
 * region / faction = 展示用拆图（demo，不进生成同步）
 * period = 预留，暂不自动构建
 */
export type NovelRelationGraphKind = 'main' | 'region' | 'faction' | 'period';

/** A named relation map under 关系库; a novel may hold several. */
export type NovelRelationGraph = {
  id: string;
  name: string;
  kind?: NovelRelationGraphKind;
  nodes: NovelRelationGraphNode[];
  edges: NovelRelationGraphEdge[];
  createdAt: ISODateString;
  updatedAt: ISODateString;
  sourceEventIds?: string[];
  stateVersion?: number;
  confidence?: number;
  locked?: boolean;
  stale?: boolean;
};

/** Chapter status in the continuation / chapter pipeline. */
