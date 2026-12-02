import { REWRITE_PASS_SCORE } from '@/constants/novel-story-state';
import { requestCompletionWithUsage } from '@/services/llm';
import { shouldAdoptRevision } from '@/services/novel-rewrite-pipeline';
import { normalizeCharacterAiSummary } from '@/domain/character-dossier-v2/ai-summary';
import {
  buildCharacterGenerationSystemPrompt,
} from '@/domain/character-dossier-v2/generation-prompt';
import {
  mergeCharacterDossierV2,
  normalizeCharacterDossierV2,
} from '@/domain/character-dossier-v2/model';
import type { CharacterAiSummary, CharacterDossierV2 } from '@/types/character-dossier-v2';
import type {
  ApiSettings,
  NovelCastCharacter,
  NovelCastCharacterPrivacy,
  NovelCastRelation,
  NovelLoreEntry,
  NovelStyleProfile,
} from '@/types/tavern';
import { normalizeCastPrivacyFields } from '@/utils/novel-dossiers';
import { loreEntriesToWorldbookEntries } from '@/utils/novel-lore';
import { scanWorldbookEntriesRecursively } from '@/utils/worldbook';
import {
  buildLockedReciprocalRelations,
  createCastRelationId,
  formatCastRelationsText,
  formatLockedRelationsForPrompt,
  mergeRelationsWithLocked,
  normalizeCastRelations,
} from '@/utils/novel-relations';
import { normalizeRelationGraphLabel } from '@/constants/novel-relation-graphs';
import { asString, generateId, normalizeAliases } from '@/utils/helpers';

import {
  mergeUsage,
  NOVEL_CREATE_USAGE_TASKS,
  requestCreateCompletion,
  resolveNovelCreateMaxTokens,
  toCreateAiUsage,
  extractJsonObject,
  type CreateAiUsage,
  type NovelFrameworkDraft,
} from './shared';
export type { SupportingCharacterCandidate, SupportingCharacterSourceSection } from './shared';

function buildRelatedLoreContext(query: string, entries: NovelLoreEntry[]) {
  return scanWorldbookEntriesRecursively(loreEntriesToWorldbookEntries(entries), query, 1200).map((entry) => entry.content).join('\n\n');
}

/** 已有角色摘要注入提示词的字符预算（可压缩层：仅防撞名参考，角色过多时优先裁剪明细）。 */
const MAX_CAST_CONTEXT_CHARS = 1600;

/** 新建侧 AI 调用 token 用量（供 UI 统计到小说 continuationStats）。 */
type CharacterAiPayload = Partial<
  Pick<
    NovelCastCharacter,
    | 'name'
    | 'aliases'
    | 'profession'
    | 'age'
    | 'gender'
    | 'height'
    | 'weight'
    | 'birthplace'
    | 'affiliation'
    | 'appearance'
    | 'personality'
    | 'speechStyle'
    | 'background'
    | 'motive'
    | 'strengths'
    | 'weaknesses'
    | 'relations'
    | 'privacy'
  >
>;

export type CharacterGenerationAiPayload = {
  cast?: CharacterAiPayload & { relations?: unknown };
  dossierV2?: Partial<CharacterDossierV2> | null;
  aiSummary?: Partial<CharacterAiSummary> | null;
};

export function normalizeAiRelations(value: unknown): NovelCastRelation[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }

  const mapped = value.map((item, index) => {
    if (!item || typeof item !== 'object') {
      return null;
    }
    const row = item as Record<string, unknown>;
    const targetName = asString(row.targetName);
    const label = asString(row.label);
    if (!targetName && !label) {
      return null;
    }
    const normalized = normalizeRelationGraphLabel(label || '熟人');

    return {
      id: asString(row.id) || createCastRelationId(),
      targetName,
      label: normalized,
      note: asString(row.note) || undefined,
      source: 'ai' as const,
      updatedAt: Date.now(),
    } satisfies NovelCastRelation;
  });

  // Post-filter: demote unsupported "恋人/配偶" labels when the note shows no
  // actual romantic context (happens when LLM hallucinates relationships).
  const sanitized = mapped.map((item) => {
    if (!item) {
      return null;
    }
    if (!isRomanticLabel(item.label)) {
      return item;
    }
    if (item.note && hasRomanticContext(item.note)) {
      return item;
    }
    // No verifiable romantic context → demote to the weakest safe label.
    return {
      ...item,
      label: isRomanticLabel(item.label) ? '旧识' : item.label,
      note: item.note
        ? `[自动修正：无恋爱依据，原标注「${item.label}」已降级为旧识] ${item.note}`
        : `[自动修正：无恋爱依据，原标注「${item.label}」已降级为旧识]`,
    } satisfies NovelCastRelation;
  });

  return normalizeCastRelations(sanitized);
}

/** Labels that imply romance / sexual partnership. */
function isRomanticLabel(label: string): boolean {
  return /^(恋人|配偶|炮友|性伴侣|情侣|情敌|男友|女友|对象)$/.test(label);
}

/** Shallow heuristic: does this note text hint at romantic context? */
function hasRomanticContext(note: string): boolean {
  return /恋爱|喜欢|爱慕|钟情|表白|追求|暧昧|心动|约会|求婚|订婚|已婚|结婚|夫妻|伴侣|情人/.test(note);
}

const CREATE_AUDIT_SYSTEM_PROMPT = `你是小说设定质量审查官。审查一段 AI 生成的设定 JSON，按以下维度检查：
- 与世界/框架设定冲突（世界观越界、具名人物与已有卡冲突）；
- 与已有角色雷同或撞名（姓名、外貌、性格、职业高度近似）；
- 关系是否有依据（已锁定关系/自建人际是否合理）；
- 内容是否空话套话、模板化；
- 字段是否完整（新建角色各字段应具体可扮演）。
输出严格为 JSON：{ "score": 0到100的整数, "issues": ["问题1", "问题2"] }，不要输出 JSON 以外的任何文字。`;

const CREATE_REVISE_SYSTEM_PROMPT = `你是小说设定修订编辑。根据审查问题修订给定设定 JSON：
- 只修有问题的地方；未标注问题的字段原样保留，不要重写无关内容。
- 保持 JSON 结构不变；姓名不得撞名，不得破坏已锁定关系。
- 只输出修订后的完整 JSON，不要解释。`;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

type CreateAuditScore = { score: number; issues: string[]; passed: boolean };

async function auditCreateDraft({
  apiSettings,
  maxTokens,
  temperature,
  purpose,
  auditUserContent,
}: {
  apiSettings: ApiSettings;
  maxTokens: number;
  temperature: number;
  purpose: string;
  auditUserContent: string;
}): Promise<CreateAuditScore & { usage: CreateAiUsage }> {
  const settings: ApiSettings = {
    ...apiSettings,
    streamingEnabled: false,
    thinkingDisabled: true,
    maxTokens,
    temperature,
  };

  const result = await requestCompletionWithUsage({
    apiSettings: settings,
    maxTokens,
    temperature,
    purpose,
    responseFormat: 'json',
    allowPartialJson: false,
    validateJson: (value) => isPlainObject(value) && typeof value.score === 'number' && Number.isFinite(value.score) && Array.isArray(value.issues),
    messages: [
      { role: 'system', content: CREATE_AUDIT_SYSTEM_PROMPT },
      { role: 'user', content: auditUserContent },
    ],
  });
  const usage = toCreateAiUsage(result);

  try {
    const payload = extractJsonObject(result.content);
    if (!isPlainObject(payload)) {
      return { score: 0, issues: [], passed: false, usage };
    }
    const rawScore = payload.score;
    const score =
      typeof rawScore === 'number' && Number.isFinite(rawScore)
        ? Math.max(0, Math.min(100, Math.round(rawScore)))
        : 0;
    const issues = Array.isArray(payload.issues)
      ? (payload.issues as unknown[]).filter((item): item is string => typeof item === 'string')
      : [];
    return { score, issues, passed: score >= REWRITE_PASS_SCORE, usage };
  } catch {
    return { score: 0, issues: [], passed: false, usage };
  }
}

async function reviseCreateDraft({
  apiSettings,
  maxTokens,
  temperature,
  purpose,
  draftJson,
  issues,
}: {
  apiSettings: ApiSettings;
  maxTokens: number;
  temperature: number;
  purpose: string;
  draftJson: string;
  issues: string[];
}): Promise<{ raw: string | null; usage: CreateAiUsage }> {
  const settings: ApiSettings = {
    ...apiSettings,
    streamingEnabled: false,
    thinkingDisabled: true,
    maxTokens,
    temperature,
  };

  const issueBlock = issues.map((issue, index) => `${index + 1}. ${issue}`).join('\n');
  const result = await requestCompletionWithUsage({
    apiSettings: settings,
    maxTokens,
    temperature,
    purpose,
    responseFormat: 'json',
    validateJson: (value) => Boolean(value && typeof value === 'object' && !Array.isArray(value)),
    messages: [
      { role: 'system', content: CREATE_REVISE_SYSTEM_PROMPT },
      {
        role: 'user',
        content: `【审查问题】\n${issueBlock}\n\n【待修订设定 JSON】\n${draftJson}\n\n请输出修订后的完整 JSON。`,
      },
    ],
  });

  try {
    extractJsonObject(result.content);
    return { raw: result.content, usage: toCreateAiUsage(result) };
  } catch {
    return { raw: null, usage: toCreateAiUsage(result) };
  }
}

/**
 * 可复用的「自检 → 修订 → 采用判定」闭环（借鉴续写的 8 维审查 + shouldAdoptRevision）。
 * - 自检未过线才修订；修订后再复审一次，用净提升判定是否采用，避免劣化覆盖。
 * - 适用于任何「JSON 生成对象 + 约束上下文」的新建场景。
 */
async function selfAuditAndReviseJson<T>(params: {
  apiSettings: ApiSettings;
  maxTokens: number;
  temperature: number;
  purpose: string;
  /** 自检上下文：应包含生成时的约束（框架/已有角色/防撞名等）。 */
  auditContext: string;
  draft: T;
  encode: (draft: T) => string;
  decode: (raw: string) => T | null;
}): Promise<{ value: T; usage: CreateAiUsage }> {
  const { draft } = params;
  const draftJson = params.encode(draft);
  let totalUsage: CreateAiUsage = { promptTokens: 0, completionTokens: 0 };

  const auditUserContent = `${params.auditContext}\n\n【待审查设定 JSON】\n${draftJson}`;

  const original = await auditCreateDraft({
    apiSettings: params.apiSettings,
    maxTokens: Math.min(params.maxTokens, 1500),
    temperature: 0.2,
    purpose: params.purpose,
    auditUserContent,
  });
  totalUsage = mergeUsage(totalUsage, original.usage);
  if (original.passed) {
    return { value: draft, usage: totalUsage };
  }

  const revised = await reviseCreateDraft({
    apiSettings: params.apiSettings,
    maxTokens: params.maxTokens,
    temperature: params.temperature,
    purpose: params.purpose,
    draftJson,
    issues: original.issues,
  });
  totalUsage = mergeUsage(totalUsage, revised.usage);
  const revisedDraft = revised.raw ? params.decode(revised.raw) : null;
  if (!revisedDraft) {
    return { value: draft, usage: totalUsage };
  }

  const followUp = await auditCreateDraft({
    apiSettings: params.apiSettings,
    maxTokens: Math.min(params.maxTokens, 1500),
    temperature: 0.2,
    purpose: params.purpose,
    auditUserContent: `${params.auditContext}\n\n【待审查设定 JSON】\n${params.encode(revisedDraft)}`,
  });
  totalUsage = mergeUsage(totalUsage, followUp.usage);

  const adopt = shouldAdoptRevision({
    originalScore: original.score,
    revisedScore: followUp.score,
    originalPassed: original.passed,
    revisedPassed: followUp.passed,
  });

  return {
    value: adopt ? revisedDraft : draft,
    usage: totalUsage,
  };
}

function resolveNovelCastMaxTokens(value: number | undefined, fallback = 3200) {
  return Math.min(Math.max(resolveNovelCreateMaxTokens(value, fallback), 1600), 4200);
}

function fillIfEmpty(current: string, next: unknown) {
  // AI sometimes emits scalar fields such as age as a number (16), even
  // though the editor stores every card field as text.  Never call trim on
  // an unnormalised model value; this used to make a valid response fail
  // after it had already been shown in debug_terminal.
  const currentText = typeof current === 'string' ? current : String(current ?? '');
  if (currentText.trim()) {
    return currentText;
  }

  return typeof next === 'string' ? next.trim() : String(next ?? '').trim();
}

/**
 * Extract a character name only from an explicit protagonist phrase. This is
 * deliberately conservative: arbitrary prose must not be turned into a name
 * and accidentally force a supporting character to become the protagonist.
 */
function extractExplicitCharacterName(value: string): string {
  const text = value.trim();
  if (!text) {
    return '';
  }

  const patterns = [
    // A role phrase such as “主角的大学同寝室友” is not a name. Require
    // either an explicit name label or a copula before extracting a name.
    /(?:主角|女主角|男主角|主人公)\s*(?:姓名|名字)\s*(?:是|叫|为|：|:)?\s*([\u4e00-\u9fffA-Za-z][\u4e00-\u9fffA-Za-z·-]{1,11})(?=\s*(?:想|要|希望|需要|必须|决定|试图|正在|的|[，,。；;：:、]|$))/u,
    /(?:主角|女主角|男主角|主人公)\s*(?:是|叫|为|：|:)\s*([\u4e00-\u9fffA-Za-z][\u4e00-\u9fffA-Za-z·-]{1,11})(?=\s*(?:想|要|希望|需要|必须|决定|试图|正在|的|[，,。；;：:、]|$))/u,
  ];

  for (const pattern of patterns) {
    const match = text.match(pattern);
    const candidate = match?.[1]?.trim() ?? '';
    // Copula phrases can still describe a role (“主角是一个大学生”).
    // Those generic noun phrases are not an identity anchor.
    if (candidate && !/^(?:一个|一名|某个|某位|普通的?|大学生|学生|男生|女生|人类|年轻人)$/u.test(candidate)) {
      return candidate;
    }
  }

  return '';
}

/** Recover gender only from an explicit phrase; a name or generic prose is not evidence. */
function extractExplicitCharacterGender(value: string): string {
  const text = value.trim();
  if (!text) {
    return '';
  }

  if (/(?:女主角|女性主角|女主|女性|女生|女人)/u.test(text)) {
    return '女';
  }
  if (/(?:男主角|男性主角|男主|男性|男生|男人)/u.test(text)) {
    return '男';
  }

  return '';
}

function createCastId() {
  return generateId('cast');
}

function normalizeAiCastCharacter(
  item: Partial<NovelCastCharacter> | null | undefined,
): NovelCastCharacter | null {
  if (!item) {
    return null;
  }

  const name = asString(item.name);

  if (!name) {
    return null;
  }

  const privacy = normalizeCastPrivacyFields(item.privacy);
  const relations = normalizeAiRelations(item.relations);
  const aliases = normalizeAliases(item.aliases).filter(
    (alias) => alias.toLowerCase() !== name.toLowerCase(),
  ).slice(0, 6);

  return {
    id: asString(item.id) || createCastId(),
    name,
    ...(aliases.length ? { aliases } : {}),
    profession: asString(item.profession),
    age: asString(item.age),
    gender: asString(item.gender),
    height: asString(item.height),
    weight: asString(item.weight),
    birthplace: asString(item.birthplace),
    affiliation: asString(item.affiliation),
    appearance: asString(item.appearance),
    personality: asString(item.personality),
    speechStyle: asString(item.speechStyle),
    background: asString(item.background),
    isProtagonist: item.isProtagonist === true,
    motive: asString(item.motive),
    strengths: asString(item.strengths),
    weaknesses: asString(item.weaknesses),
    ...(relations ? { relations } : {}),
    ...(privacy ? { privacy } : {}),
  };
}

function mergePrivacyDraft(
  current: NovelCastCharacter['privacy'] | undefined,
  generated: NovelCastCharacter['privacy'] | undefined,
  nsfwEnabled: boolean,
): NovelCastCharacterPrivacy | undefined {
  // SFW: never accept AI privacy / erotic field output.
  if (!nsfwEnabled) {
    return normalizeCastPrivacyFields(current);
  }

  const cur = normalizeCastPrivacyFields(current) ?? {};
  const gen = normalizeCastPrivacyFields(generated) ?? {};

  return normalizeCastPrivacyFields({
    genitals: fillIfEmpty(cur.genitals ?? '', gen.genitals),
    chest: fillIfEmpty(cur.chest ?? '', gen.chest),
    erogenousZones: fillIfEmpty(cur.erogenousZones ?? '', gen.erogenousZones),
    scent: fillIfEmpty(cur.scent ?? '', gen.scent),
    xp: fillIfEmpty(cur.xp ?? '', gen.xp),
    masturbationHabits: fillIfEmpty(
      cur.masturbationHabits ?? '',
      gen.masturbationHabits,
    ),
    taboo: fillIfEmpty(cur.taboo ?? '', gen.taboo),
  });
}

function mergeCharacterDraft(
  current: NovelCastCharacter,
  generated: CharacterAiPayload,
  generatedDossier: unknown,
  generatedSummary: unknown,
  nsfwEnabled: boolean,
  lockedRelations?: NovelCastRelation[] | null,
): NovelCastCharacter {
  const privacy = mergePrivacyDraft(current.privacy, generated.privacy, nsfwEnabled);
  const baseRelations =
    current.relations?.length
      ? current.relations
      : generated.relations?.length
        ? generated.relations
        : undefined;
  // Locked bonds from other cards always win (roommate / kinship / etc.).
  const relations = mergeRelationsWithLocked(baseRelations, lockedRelations);
  const currentAliases = normalizeAliases(current.aliases);
  const aliases = (currentAliases.length ? currentAliases : normalizeAliases(generated.aliases))
    .filter((alias) => alias.toLowerCase() !== (current.name || asString(generated.name)).trim().toLowerCase())
    .slice(0, 6);

  const mergedCharacter: NovelCastCharacter = {
    ...current,
    name: fillIfEmpty(current.name, generated.name),
    aliases,
    profession: fillIfEmpty(current.profession, generated.profession),
    age: fillIfEmpty(current.age, generated.age),
    gender: fillIfEmpty(current.gender, generated.gender),
    height: fillIfEmpty(current.height, generated.height),
    weight: fillIfEmpty(current.weight, generated.weight),
    birthplace: fillIfEmpty(current.birthplace ?? '', generated.birthplace),
    affiliation: fillIfEmpty(current.affiliation ?? '', generated.affiliation),
    appearance: fillIfEmpty(current.appearance, generated.appearance),
    personality: fillIfEmpty(current.personality, generated.personality),
    speechStyle: fillIfEmpty(current.speechStyle, generated.speechStyle),
    background: fillIfEmpty(current.background, generated.background),
    motive: fillIfEmpty(current.motive ?? '', generated.motive),
    strengths: fillIfEmpty(current.strengths ?? '', generated.strengths),
    weaknesses: fillIfEmpty(current.weaknesses ?? '', generated.weaknesses),
    isProtagonist: current.isProtagonist === true,
    ...(relations ? { relations } : { relations: undefined }),
    ...(privacy ? { privacy } : { privacy: undefined }),
  };
  const dossierV2 = mergeCharacterDossierV2(
    current.dossierV2,
    generatedDossier,
    mergedCharacter,
    { includePrivate: nsfwEnabled },
  );
  const withDossier = { ...mergedCharacter, dossierV2 };
  return {
    ...withDossier,
    aiSummary: normalizeCharacterAiSummary(generatedSummary, withDossier, dossierV2),
  };
}

function summarizeExistingCastForPrompt(
  existingCast: NovelCastCharacter[],
  excludeId?: string,
  maxChars = MAX_CAST_CONTEXT_CHARS,
): string {
  const others = existingCast.filter(
    (item) => item.id !== excludeId && item.name.trim(),
  );

  if (others.length === 0) {
    return '';
  }

  const lines = others.map((item, index) => {
    const role = item.isProtagonist ? '主角' : '配角';
    const relationText = formatCastRelationsText(item.relations);
    const bits = [
      `姓名=${item.name.trim()}`,
      `身份=${role}`,
      item.gender.trim() ? `性别=${item.gender.trim()}` : '',
      item.age.trim() ? `年龄=${item.age.trim()}` : '',
      item.profession.trim() ? `职业=${item.profession.trim()}` : '',
      item.affiliation?.trim() ? `阵营=${item.affiliation.trim().slice(0, 24)}` : '',
      item.dossierV2?.public.residence?.trim()
        ? `居住地=${item.dossierV2.public.residence.trim().slice(0, 40)}`
        : '',
      item.personality.trim()
        ? `性格要点=${item.personality.trim().slice(0, 40)}`
        : '',
      item.motive?.trim() ? `动机=${item.motive.trim().slice(0, 30)}` : '',
      relationText
        ? `关联关系=${relationText.split('\n').join('；')}`
        : '',
    ].filter(Boolean);
    return `${index + 1}. ${bits.join('；')}`;
  });

  const reservedNames = others.map((item) => item.name.trim()).filter(Boolean);

  // 固定规则块（不可压缩）：防撞名硬约束始终完整保留。
  const fixedRules = [
    '新角色必须与上列每个人在姓名、外貌、性格、职业定位、语气上明显不同；不要复刻主角模板。',
    '禁止为了「融入群像」而硬把新角色挂到上列每个人身上：没有关系依据、也无剧情必要，就不要写与已有角色的关联。',
    '用户要求或原文证据已明确与某个已有角色的关系时，必须保留该人名和关系，不得随机换人。',
    '例外：若上列某人的「关联关系」已明确点名当前正在生成的名字（或你主动采用该未建卡姓名作为当前角色名），则必须继承那一条固定纽带，禁止改成无关或矛盾关系。',
  ].join('\n');
  const reservedNameBlock = `【禁用姓名】${reservedNames.join('、')}`;
  const header = `【已有角色（用于防撞名，也用于匹配用户要求或原文已明确的关系）】`;

  // 可压缩层：角色明细行按总预算裁剪（保留靠前角色），角色过多时不撑爆 prompt。
  const fixedLength = header.length + reservedNameBlock.length + fixedRules.length;
  const budget = Math.max(300, Math.round(maxChars));
  let keptLines = lines;
  for (let count = lines.length; count >= 1; count -= 1) {
    const candidate = lines.slice(0, count).join('\n');
    if (count === 1 || candidate.length + fixedLength <= budget) {
      keptLines = lines.slice(0, count);
      break;
    }
  }
  const dropped = lines.length - keptLines.length;

  return [
    header,
    ...keptLines,
    reservedNameBlock,
    ...(dropped > 0
      ? [`（另有 ${dropped} 位角色明细因字数限制省略，姓名仍列入【禁用姓名】）`]
      : []),
    fixedRules,
  ].join('\n');
}

/** 将续写分析产出的文风画像格式化为提示词块（无有效字段时返回空串）。 */
export function formatStyleProfileForPrompt(profile?: NovelStyleProfile | null): string {
  if (!profile) {
    return '';
  }
  const parts = [
    profile.pointOfView?.trim() ? `视角：${profile.pointOfView.trim()}` : '',
    profile.sentenceLength?.trim() ? `句长：${profile.sentenceLength.trim()}` : '',
    profile.dialogueRatio?.trim() ? `对话比例：${profile.dialogueRatio.trim()}` : '',
    profile.pacing?.trim() ? `节奏：${profile.pacing.trim()}` : '',
    profile.languageFeatures?.trim() ? `语言风格：${profile.languageFeatures.trim()}` : '',
  ].filter(Boolean);
  return parts.length
    ? `【文风画像（设定描述须贴合小说正文风格）】${parts.join('；')}`
    : '';
}

function buildCharacterSystemPrompt(nsfwEnabled: boolean) {
  return buildCharacterGenerationSystemPrompt(nsfwEnabled);
}

export async function generateNovelCastCharacter({
  apiSettings,
  novelCreateMaxTokens,
  novelName,
  intro,
  shortIntro,
  detailedIntro,
  framework,
  current,
  existingCast = [],
  loreEntries = [],
  userBrief = '',
  nsfwEnabled = false,
  nsfwPrompt: _nsfwPrompt,
  onUsage,
  styleProfile,
  worldContext,
  contextMode = 'full',
  enableQualityAudit = false,
  signal,
}: {
  apiSettings: ApiSettings;
  novelCreateMaxTokens?: number;
  novelName: string;
  intro?: string;
  /** @deprecated Prefer intro */
  shortIntro?: string;
  /** @deprecated Prefer intro */
  detailedIntro?: string;
  framework: Omit<NovelFrameworkDraft, 'cast'>;
  current: NovelCastCharacter;
  /** Other cast cards already on this novel — used to avoid clones. */
  existingCast?: NovelCastCharacter[];
  loreEntries?: NovelLoreEntry[];
  userBrief?: string;
  /** When true, AI should fill privacy erotic fields; when false, strip/ignore them. */
  nsfwEnabled?: boolean;
  /**
   * Ignored for cast create. Writing extensions only apply to prose generation;
   * dossiers use their own field-specific prompt.
   * @deprecated
   */
  nsfwPrompt?: string;
  /** 回调本次生成（含可选纠错/自检修订）累计 token 用量。 */
  onUsage?: (usage: CreateAiUsage) => void;
  /** 已有小说的文风画像（续写分析产物），注入生成提示词以保持文风一致。 */
  styleProfile?: NovelStyleProfile | null;
  /** Current quick-travel world context; kept separate from the novel-level framework. */
  worldContext?: string;
  /** Use a compact world-only context when generating from imported text. */
  contextMode?: 'full' | 'compact';
  /**
   * 是否在生成后同步执行关系校验与自检修订。默认关闭，避免一次点击
   * 串行触发多次模型请求；需要高质量复核时可由显式操作开启。
   */
  enableQualityAudit?: boolean;
  signal?: AbortSignal;
}): Promise<NovelCastCharacter> {
  const allowNsfw = nsfwEnabled === true;
  const workIntro =
    intro?.trim() ||
    [shortIntro?.trim(), detailedIntro?.trim()].filter(Boolean).join('\n\n');
  const existingSummary = summarizeExistingCastForPrompt(
    existingCast,
    current.id,
    MAX_CAST_CONTEXT_CHARS,
  );
  const styleProfileBlock = formatStyleProfileForPrompt(styleProfile);
  // A request for a supporting character may name the protagonist as context.
  // Only anchor protagonist names while actually creating/editing that protagonist.
  const explicitBriefName = current.isProtagonist === true || existingCast.length === 0
    ? extractExplicitCharacterName(userBrief) : '';
  const requestedName = (explicitBriefName || current.name.trim()).toLowerCase();
  const requestedExistingCharacter = existingCast.find(
    (item) => item.id !== current.id && item.name.trim().toLowerCase() === requestedName,
  );
  const reservedNames = new Set(
    existingCast
      .filter(
        (item) =>
          item.id !== current.id &&
          item.name.trim() &&
          item.id !== requestedExistingCharacter?.id,
      )
      .map((item) => item.name.trim().toLowerCase()),
  );
  const creatingNew = !current.name.trim();
  // The first protagonist card may still have an empty draft because the
  // user selects「是否主角」after opening the card. An empty cast is the
  // unambiguous first-card case; later supporting cards must remain free to
  // use their own names even if an old draft has no marked protagonist.
  const shouldAnchorFrameworkProtagonist = current.isProtagonist === true || existingCast.length === 0;
  const protagonistNameAnchor =
    current.name.trim() ||
    explicitBriefName ||
    (shouldAnchorFrameworkProtagonist ? framework.playerName.trim() : '');
  const explicitBriefGender = extractExplicitCharacterGender(userBrief);
  const protagonistGenderAnchor =
    current.gender.trim() ||
    explicitBriefGender ||
    (shouldAnchorFrameworkProtagonist
      ? framework.playerGender.trim()
      : '');
  const normalizedWorldContext = typeof worldContext === 'string' ? worldContext.trim() : '';
  const temperature = creatingNew
    ? Math.min(Math.max(apiSettings.temperature, 0.85), 1)
    : Math.min(apiSettings.temperature, 0.75);
  const quickTravelProtagonistCore = normalizedWorldContext && contextMode !== 'compact'
    ? {
        playerName: framework.playerName,
        playerPersona: framework.playerPersona,
        playerMotive: framework.playerMotive,
        playerGender: framework.playerGender,
        playerAge: framework.playerAge,
        playerPersonality: framework.playerPersonality,
        playerSpeechStyle: framework.playerSpeechStyle,
        playerBackground: framework.playerBackground,
        playerHabits: framework.playerHabits,
        playerStrengths: framework.playerStrengths,
        playerWeaknesses: framework.playerWeaknesses,
        playerSecrets: framework.playerSecrets,
      }
    : null;

  function resolveLockedRelations(nameHint?: string | null) {
    const subject = {
      id: current.id,
      name: nameHint?.trim() || current.name,
    };
    const fromCast = buildLockedReciprocalRelations(existingCast, subject);
    return fromCast;
  }

  async function requestOnce(extraUserNote = '') {
    const effectiveCurrent =
      creatingNew && (protagonistNameAnchor || protagonistGenderAnchor)
        ? {
            ...current,
            ...(protagonistNameAnchor ? { name: protagonistNameAnchor } : {}),
            ...(protagonistGenderAnchor ? { gender: protagonistGenderAnchor } : {}),
          }
        : current;
    const lockedRelations = resolveLockedRelations(effectiveCurrent.name);
    const lockedBlock = formatLockedRelationsForPrompt(lockedRelations);
    // Seed draft relations so AI sees locks even when current.relations is empty.
    const draftRelations =
      mergeRelationsWithLocked(current.relations, lockedRelations) ?? [];
    const effectiveWorldContext =
      normalizedWorldContext ||
      [
        framework.worldName?.trim() ? `世界名称：${framework.worldName.trim()}` : '',
        framework.worldEra?.trim() ? `时代与设定：${framework.worldEra.trim()}` : '',
        framework.gameRules?.trim() ? `世界规则：${framework.gameRules.trim()}` : '',
      ]
        .filter(Boolean)
        .join('\n');

    const relatedLore = buildRelatedLoreContext([
      userBrief, effectiveWorldContext, normalizedWorldContext ? '' : workIntro,
      current.name, ...(current.aliases ?? []), current.profession,
      current.birthplace, current.affiliation, current.background,
      formatCastRelationsText(draftRelations),
    ].filter(Boolean).join('\n'), loreEntries);

    // 上下文分层（借鉴续写管线 buildRewriteContext）：
    // 不可压缩层 = 必守约束（框架 / 已锁定关系 / 用户要求 / 当前草稿）；
    // 可压缩层 = 已有角色摘要（仅防撞名参考，受字符预算约束）。
    const protectedParts = [
      `【小说名称】${novelName.trim() || '未命名'}`,
      normalizedWorldContext
        ? ''
        : workIntro
          ? `【作品介绍】${workIntro}`
          : '',
      effectiveWorldContext
        ? `【当前小世界约束】\n${effectiveWorldContext}\n这里只能使用这个当前小世界的时代、规则、任务和身份设定。其他小世界、外层小说世界和完整原定剧情不属于本次角色生成上下文。当前角色必须服从这个小世界，不能继承外层无限流主世界的职业、背景、阵营或剧情。已有角色卡只以【已有角色】区块为准。`
        : `【世界与主角框架】\n${JSON.stringify(framework, null, 2)}`,
      quickTravelProtagonistCore
        ? `【跨世界主角核心】\n${JSON.stringify(quickTravelProtagonistCore, null, 2)}\n当前角色的姓名、职业、外貌、家庭和社会关系以当前小世界角色卡为准，不要把主角核心卡的身份字段直接复制成当前世界身份。`
        : '',
      lockedBlock,
      relatedLore ? `【相关世界设定】\n${relatedLore}\n这些资料用于保持背景一致，保留作者要求和当前草稿中已确定的事实。` : '',
      userBrief.trim()
        ? `【用户人物设定描述】${userBrief.trim()}`
        : '【用户人物设定描述】（未额外填写；请原创补全，与已有角色明显差分；关系勿硬挂已有角色）',
      protagonistNameAnchor
        ? `【角色姓名硬约束】${protagonistNameAnchor}\n这是作者已经确定的当前主角/角色姓名，必须原样保留，不得改成其他人物或另造姓名。`
        : '',
      protagonistGenderAnchor
        ? `【角色性别硬约束】${protagonistGenderAnchor}\n这是作者已经确定的当前主角/角色性别，必须保持一致，不得根据姓名或模型偏好改写。`
        : '',
      requestedExistingCharacter
        ? `【用户指定的当前世界已有角色】\n${JSON.stringify(requestedExistingCharacter, null, 2)}\n这是当前小世界中已经建立的角色卡。请沿用其姓名、身份、背景和关系进行补全，不要把它当作新角色，也不要改名。`
        : '',
      styleProfileBlock,
      `【内容模式】${allowNsfw ? 'NSFW（需补全隐私词条）' : 'SFW（禁止色情词条）'}`,
      `【当前角色草稿（非空项请勿覆盖）】\n${JSON.stringify(
        {
          name: effectiveCurrent.name,
          profession: effectiveCurrent.profession,
          age: effectiveCurrent.age,
          gender: effectiveCurrent.gender,
          height: effectiveCurrent.height,
          weight: effectiveCurrent.weight,
          birthplace: effectiveCurrent.birthplace ?? '',
          affiliation: effectiveCurrent.affiliation ?? '',
          appearance: effectiveCurrent.appearance,
          personality: effectiveCurrent.personality,
          speechStyle: effectiveCurrent.speechStyle,
          background: effectiveCurrent.background,
          motive: effectiveCurrent.motive ?? '',
          strengths: effectiveCurrent.strengths ?? '',
          weaknesses: effectiveCurrent.weaknesses ?? '',
          relations: draftRelations,
          dossierV2: normalizeCharacterDossierV2(effectiveCurrent.dossierV2, effectiveCurrent),
          aiSummary: effectiveCurrent.aiSummary,
        },
        null,
        2,
      )}`,
      creatingNew
        ? '这是新建角色：姓名留空时必须原创新名；严禁使用【禁用姓名】中的任何名字。用户描述或原文证据已明确人物关系时，必须原样写入 relations，不得随机换人或追加无关关系；完全没有关系信息时才补 1～2 条合理人际。'
        : '这是补全已有草稿：保留已有非空字段，只填空缺。',
      'background 只写此人自身出身与过往；人际写入 relations。用户要求、原文证据、当前草稿和已锁定关系的优先级高于自由补全。不要输出 habits / secrets / notes。',
      draftRelations.length || lockedRelations.length
        ? '已有明确关系：必须全部保留，不得为了凑数追加随机具名人物。'
        : '目前没有明确关系：只补充 1～2 条符合身份、背景和当前世界的合理人际，不得批量造人。',
      allowNsfw
        ? '请按专用档案规则补全 dossierV2.private 的空缺项。不要输出旧版 privacy / playerPrivacy 字段。'
        : '请补全空缺字段；不要输出任何色情词条。',
    ];
    const compressibleParts = [existingSummary];

    const userContent = [
      ...protectedParts,
      ...compressibleParts,
      extraUserNote,
    ]
      .filter(Boolean)
      .join('\n\n');

    const { raw, usage } = await requestCreateCompletion({
      apiSettings,
      maxTokens: resolveNovelCastMaxTokens(novelCreateMaxTokens),
      temperature,
      purpose: NOVEL_CREATE_USAGE_TASKS.cast,
      systemPrompt: buildCharacterSystemPrompt(allowNsfw),
      userContent,
      signal,
      validate: (text) => {
        const parsed = extractJsonObject(text) as CharacterGenerationAiPayload | null;
        if (!parsed || !isPlainObject(parsed.cast)) return false;
        const name = fillIfEmpty(effectiveCurrent.name, asString(parsed.cast.name));
        return Boolean(name.trim());
      },
    });

    const parsed = extractJsonObject(raw) as CharacterGenerationAiPayload;
    if (!parsed || typeof parsed !== 'object') {
      throw new Error('AI 返回格式无效。');
    }

    const parsedCast = parsed.cast;
    if (!parsedCast || typeof parsedCast !== 'object') {
      throw new Error('AI 返回缺少 cast 角色字段。');
    }

    const payload: CharacterAiPayload = {
      ...parsedCast,
      relations: normalizeAiRelations(parsedCast.relations),
    };

    const mergedName = fillIfEmpty(effectiveCurrent.name, payload.name);
    // Re-resolve locks after name is known (new card may adopt an off-cast name).
    const lockedForMerge = resolveLockedRelations(mergedName);
    const merged = mergeCharacterDraft(
      effectiveCurrent,
      payload,
      parsed.dossierV2,
      parsed.aiSummary,
      allowNsfw,
      lockedForMerge,
    );
    if (!merged.name.trim()) {
      throw new Error('AI 未生成角色姓名。');
    }

    return { merged, usage };
  }

  let totalUsage: CreateAiUsage = { promptTokens: 0, completionTokens: 0 };

  const first = await requestOnce();
  totalUsage = mergeUsage(totalUsage, first.usage);
  let merged = first.merged;
  const collided = reservedNames.has(merged.name.trim().toLowerCase());
  if (collided) {
    const retry = await requestOnce(
      `【纠错】上一稿姓名「${merged.name.trim()}」与已有角色撞名。必须更换全新姓名，并加大外貌/性格/职业差分，禁止只改一两个字。`,
    );
    totalUsage = mergeUsage(totalUsage, retry.usage);
    merged = retry.merged;
    if (reservedNames.has(merged.name.trim().toLowerCase())) {
      throw new Error(
        `生成结果与已有角色「${merged.name.trim()}」重名。请换描述后再试，或先改姓名。`,
      );
    }
  }

  // 新建角色走「自检 → 修订 → 采用判定」闭环，保证与框架/已有卡一致、避免套话。
  if (creatingNew && enableQualityAudit) {
    const audited = await selfAuditAndReviseJson({
      apiSettings,
      maxTokens: resolveNovelCastMaxTokens(novelCreateMaxTokens, 3600),
      temperature,
      purpose: NOVEL_CREATE_USAGE_TASKS.cast,
      auditContext: [
        `【小说名称】${novelName.trim() || '未命名'}`,
        workIntro ? `【作品介绍】${workIntro}` : '',
        `【世界与主角框架】\n${JSON.stringify(framework, null, 2)}`,
        styleProfileBlock,
        `【已有角色（防撞名）】\n${existingSummary}`,
        `【内容模式】${allowNsfw ? 'NSFW（需补全隐私词条）' : 'SFW（禁止色情词条）'}`,
        `【本次约束】新角色须保留用户要求和原文中明确的人物关系；完全没有关系信息时才补 1～2 条合理人际。`,
      ]
        .filter(Boolean)
        .join('\n\n'),
      draft: merged,
      encode: (draft) =>
        JSON.stringify(
          {
            cast: {
              name: draft.name,
              profession: draft.profession,
              age: draft.age,
              gender: draft.gender,
              height: draft.height,
              weight: draft.weight,
              birthplace: draft.birthplace,
              affiliation: draft.affiliation,
              appearance: draft.appearance,
              personality: draft.personality,
              speechStyle: draft.speechStyle,
              background: draft.background,
              motive: draft.motive,
              strengths: draft.strengths,
              weaknesses: draft.weaknesses,
              relations: draft.relations,
            },
            dossierV2: draft.dossierV2,
            aiSummary: draft.aiSummary,
          },
          null,
          2,
        ),
      decode: (raw) => {
        try {
          const parsed = extractJsonObject(raw) as CharacterGenerationAiPayload;
          const normalized = normalizeAiCastCharacter(parsed.cast);
          if (!normalized?.name?.trim()) {
            return null;
          }
          const revised: NovelCastCharacter = {
            ...merged,
            ...normalized,
            id: merged.id,
            isProtagonist: merged.isProtagonist === true,
            relations: normalizeAiRelations(parsed.cast?.relations) ?? merged.relations,
            portraitUri: merged.portraitUri,
            portraitFocus: merged.portraitFocus,
          };
          const dossierV2 = mergeCharacterDossierV2(
            merged.dossierV2,
            parsed.dossierV2,
            revised,
            { includePrivate: allowNsfw },
          );
          const withDossier = { ...revised, dossierV2 };
          return {
            ...withDossier,
            aiSummary: normalizeCharacterAiSummary(
              parsed.aiSummary ?? merged.aiSummary,
              withDossier,
              dossierV2,
            ),
          };
        } catch {
          return null;
        }
      },
    });
    merged = audited.value;
    totalUsage = mergeUsage(totalUsage, audited.usage);
  }

  const finalDossier = normalizeCharacterDossierV2(merged.dossierV2, merged);
  merged = {
    ...merged,
    dossierV2: finalDossier,
    aiSummary: normalizeCharacterAiSummary(merged.aiSummary, merged, finalDossier),
  };
  onUsage?.(totalUsage);
  return merged;
}

export function createEmptyCastCharacter(
  options?: { isProtagonist?: boolean },
): NovelCastCharacter {
  return {
    id: createCastId(),
    name: '',
    profession: '',
    age: '',
    gender: '',
    height: '',
    weight: '',
    birthplace: '',
    affiliation: '',
    appearance: '',
    personality: '',
    speechStyle: '',
    background: '',
    isProtagonist: options?.isProtagonist === true,
    motive: '',
    strengths: '',
    weaknesses: '',
  };
}

