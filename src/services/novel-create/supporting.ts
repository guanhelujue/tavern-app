import { requestCreateCompletion, resolveNovelCreateMaxTokens, NOVEL_CREATE_USAGE_TASKS, type CreateAiUsage, type NovelFrameworkDraft, type SupportingCharacterCandidate, type SupportingCharacterSourceSection } from './shared';
import type { ApiSettings, NovelCastCharacter, NovelLoreEntry, NovelStyleProfile } from '@/types/tavern';
import { normalizeCharacterAiSummary } from '@/domain/character-dossier-v2/ai-summary';
import { buildSupportingCharacterGenerationSystemPrompt } from '@/domain/character-dossier-v2/generation-prompt';
import { mergeCharacterDossierV2 } from '@/domain/character-dossier-v2/model';
import { normalizeAliases } from '@/utils/helpers';
import { extractAiJsonArray } from '@/utils/ai-json';
import {
  createEmptyCastCharacter,
  formatStyleProfileForPrompt,
  generateNovelCastCharacter,
  normalizeAiRelations,
  type CharacterGenerationAiPayload,
} from './character';
function isPlainObject(value: unknown): value is Record<string, unknown> { return typeof value === 'object' && value !== null && !Array.isArray(value); }

const MAX_SUPPORTING_IMPORT_CANDIDATES = 6;
const MAX_SUPPORTING_IMPORT_SECTION_CHARS = 6500;

function truncateSupportingImportSection(content: string, maxChars = MAX_SUPPORTING_IMPORT_SECTION_CHARS) {
  const text = content.trim();
  if (text.length <= maxChars) {
    return text;
  }
  const head = Math.floor(maxChars * 0.65);
  const tail = maxChars - head;
  return `${text.slice(0, head)}\n…（中间内容已省略）…\n${text.slice(-tail)}`;
}

function buildCompactSupportingWorldContext(
  framework: Omit<NovelFrameworkDraft, 'cast'>,
  worldContext?: string,
) {
  return [
    framework.worldName?.trim() ? `世界名称：${framework.worldName.trim()}` : '',
    framework.worldEra?.trim() ? `时代与设定：${framework.worldEra.trim()}` : '',
    framework.worldTone?.trim() ? `世界基调：${framework.worldTone.trim()}` : '',
    framework.gameRules?.trim() ? `世界规则：${framework.gameRules.trim()}` : '',
    worldContext?.trim() ? `当前小世界补充：${worldContext.trim()}` : '',
  ]
    .filter(Boolean)
    .join('\n')
    .slice(0, 2800) || '世界设定：未提供；请只做不违背原文的常规补全。';
}

function normalizeSupportingCandidate(
  value: unknown,
  sourceLabel: string,
  reservedNames: Set<string>,
): SupportingCharacterCandidate | null {
  if (!isPlainObject(value) || typeof value.name !== 'string') {
    return null;
  }
  const name = value.name.trim();
  if (
    !name ||
    name.length > 20 ||
    reservedNames.has(name.toLowerCase()) ||
    (/^[0-9一二三四五六七八九十百千万亿]+/.test(name) && name.length <= 4)
  ) {
    return null;
  }
  const evidence = Array.isArray(value.evidence)
    ? value.evidence
        .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
        .map((item) => item.trim().slice(0, 260))
        .slice(0, 3)
    : [];
  return {
    name,
    role: typeof value.role === 'string' ? value.role.trim().slice(0, 80) : undefined,
    evidence,
    sourceLabel: sourceLabel.trim() || undefined,
  };
}

export async function identifySupportingCharacterCandidates({
  apiSettings,
  novelCreateMaxTokens,
  sourceSections,
  existingCast,
  loreEntries = [],
  reservedNameHints = [],
  onUsage,
  signal,
}: {
  apiSettings: ApiSettings;
  novelCreateMaxTokens?: number;
  sourceSections: SupportingCharacterSourceSection[];
  existingCast: NovelCastCharacter[];
  loreEntries?: NovelLoreEntry[];
  reservedNameHints?: string[];
  onUsage?: (usage: CreateAiUsage) => void;
  signal?: AbortSignal;
}): Promise<SupportingCharacterCandidate[]> {
  const reservedNames = new Set(
    [
      ...existingCast.flatMap((item) => [item.name.trim(), ...(item.aliases ?? [])]),
      ...reservedNameHints,
    ]
      .map((name) => name.trim().toLowerCase())
      .filter(Boolean),
  );
  const candidates = new Map<string, SupportingCharacterCandidate>();
  const sections = sourceSections
    .map((section) => ({ label: section.label.trim(), content: section.content.trim() }))
    .filter((section) => section.content.length > 0);
  const batches: SupportingCharacterSourceSection[] = [];
  let batchLabel: string[] = [];
  let batchContent = '';
  for (const section of sections) {
    const nextContent = batchContent
      ? `${batchContent}\n\n【${section.label || '未标注来源'}】\n${section.content}`
      : section.content;
    if (batchContent && nextContent.length > MAX_SUPPORTING_IMPORT_SECTION_CHARS) {
      batches.push({ label: batchLabel.join('、'), content: batchContent });
      batchLabel = [];
      batchContent = section.content;
    } else {
      batchContent = nextContent;
    }
    if (section.label) {
      batchLabel.push(section.label);
    }
  }
  if (batchContent) {
    batches.push({ label: batchLabel.join('、'), content: batchContent });
  }

  for (const section of batches) {
    if (signal?.aborted) throw Object.assign(new Error('配角识别已取消。'), { name: 'AbortError' });
    const systemPrompt = `你是小说正文中的人物候选识别器。只负责从给定片段中找出值得建立角色卡的新配角，不生成完整角色卡。
只输出 JSON 数组，每项格式：{"name":"人物姓名","role":"身份（可选）","evidence":["原文证据1","原文证据2"]}。
规则：
1. 必须有明确姓名，并且在片段中有实质性台词、行为、外貌或身份描写；路人、泛称和只被顺带提到的人忽略。
2. 已有角色名单中的人物不要输出。
3. evidence 必须逐字摘录片段中的短句，不要改写，不要补写；优先包含身份和人物关系证据，最多 3 条。
4. 不要生成身高、体重、关系、背景或其他完整设定。没有候选时输出 []。`;
    const userContent = [
      `【已有角色】${[...reservedNames].join('、') || '（暂无）'}`,
      `【正文片段｜${section.label || '未标注来源'}】\n${truncateSupportingImportSection(section.content)}`,
      '请只返回候选人物数组。',
    ].join('\n\n');

    const { raw, usage } = await requestCreateCompletion({
      apiSettings,
      maxTokens: Math.min(resolveNovelCreateMaxTokens(novelCreateMaxTokens, 1600), 2200),
      temperature: 0.2,
      purpose: 'create-supporting-candidates',
      systemPrompt,
      userContent,
      signal,
      validate: (text) => {
        const parsed = extractJsonArray(text);
        if (!Array.isArray(parsed)) {
          throw new Error('候选人物结果不是数组');
        }
        return true;
      },
    });
    onUsage?.(usage);

    const parsed = extractJsonArray(raw);
    if (!Array.isArray(parsed)) {
      continue;
    }
    for (const rawCandidate of parsed) {
      const candidate = normalizeSupportingCandidate(rawCandidate, section.label, reservedNames);
      if (!candidate) {
        continue;
      }
      const key = candidate.name.toLowerCase();
      const previous = candidates.get(key);
      if (!previous) {
        candidates.set(key, candidate);
      } else {
        candidates.set(key, {
          ...previous,
          role: previous.role || candidate.role,
          evidence: [...new Set([...previous.evidence, ...candidate.evidence])].slice(0, 3),
        });
      }
      if (candidates.size >= MAX_SUPPORTING_IMPORT_CANDIDATES) {
        break;
      }
    }
    if (candidates.size >= MAX_SUPPORTING_IMPORT_CANDIDATES) {
      break;
    }
  }

  return [...candidates.values()];
}

async function generateSupportingCharactersByEvidence({
  apiSettings,
  novelCreateMaxTokens,
  novelName,
  intro,
  framework,
  existingCast,
  loreEntries = [],
  recentReplyContent,
  currentChapter,
  nsfwEnabled,
  onUsage,
  styleProfile,
  worldContext,
  sourceSections,
  candidateHints,
  reservedNameHints,
  signal,
}: {
  apiSettings: ApiSettings;
  novelCreateMaxTokens?: number;
  novelName: string;
  intro?: string;
  framework: Omit<NovelFrameworkDraft, 'cast'>;
  existingCast: NovelCastCharacter[];
  loreEntries?: NovelLoreEntry[];
  recentReplyContent: string;
  currentChapter?: string;
  nsfwEnabled: boolean;
  onUsage?: (usage: CreateAiUsage) => void;
  styleProfile?: NovelStyleProfile | null;
  worldContext?: string;
  sourceSections?: SupportingCharacterSourceSection[];
  candidateHints?: SupportingCharacterCandidate[];
  reservedNameHints?: string[];
  signal?: AbortSignal;
}): Promise<NovelCastCharacter[]> {
  const sections = sourceSections?.length
    ? sourceSections
    : [{ label: currentChapter || '当前回复', content: recentReplyContent }];
  const candidates = candidateHints?.length
    ? candidateHints.slice(0, MAX_SUPPORTING_IMPORT_CANDIDATES)
    : await identifySupportingCharacterCandidates({
        apiSettings,
        novelCreateMaxTokens,
        sourceSections: sections,
        existingCast,
        reservedNameHints: [...(reservedNameHints ?? []), framework.playerName],
        onUsage,
        signal,
      });

  if (candidates.length === 0) {
    throw new Error('正文中未检测到可建档的具名配角。');
  }

  const compactWorldContext = buildCompactSupportingWorldContext(framework, worldContext);
  const generated: NovelCastCharacter[] = [];
  const existingNames = new Set(
    [
      ...existingCast.map((item) => item.name.trim()),
      ...(reservedNameHints ?? []),
    ]
      .map((name) => name.trim().toLowerCase())
      .filter(Boolean),
  );

  for (const candidate of candidates) {
    if (signal?.aborted) throw Object.assign(new Error('配角生成已取消。'), { name: 'AbortError' });
    if (existingNames.has(candidate.name.trim().toLowerCase())) {
      continue;
    }
    const seed = createEmptyCastCharacter();
    seed.name = candidate.name;
    const evidenceBlock = candidate.evidence.length
      ? candidate.evidence.map((item) => `- ${item}`).join('\n')
      : '（原文没有可直接摘录的短句；请仅按上下文合理补全）';
    const userBrief = [
      `这是“从正文导入配角”流程，当前候选姓名已确定为「${candidate.name}」，不得改名。`,
      candidate.role ? `正文中显示的身份线索：${candidate.role}` : '',
      `原文证据（明确事实优先，保持原意）：\n${evidenceBlock}`,
      '请把原文明确内容优先写入对应字段；原文已明确的人名和关系必须原样写入 relations，不得换人或随机改关系。正文未写到的外貌、年龄、身高、体重、性格、背景等允许根据世界设定合理补全；如果完全没有人际信息，再补 1～2 条合理关系。',
    ]
      .filter(Boolean)
      .join('\n');

    try {
      const card = await generateNovelCastCharacter({
        apiSettings,
        novelCreateMaxTokens,
        novelName,
        intro,
        framework,
        current: seed,
        existingCast,
        loreEntries,
        userBrief,
        nsfwEnabled,
        onUsage,
        styleProfile,
        worldContext: compactWorldContext,
        contextMode: 'compact',
        signal,
        enableQualityAudit: false,
      });
      generated.push({
        ...card,
        generatedFromReply: true,
        sourceChapter: candidate.sourceLabel?.trim() || currentChapter?.trim() || undefined,
      });
    } catch {
      // 单个候选失败不影响其余人物，避免一名坏候选阻塞整次导入。
    }
  }

  if (generated.length === 0) {
    throw new Error('候选人物均未能生成角色卡，请缩小正文范围后重试。');
  }
  return generated;
}

/**
 * Extract supporting characters from an AI reply and generate full dossiers
 * with the same completeness as normal AI character generation.
 * Returns an array of cast characters ready for user review before insertion.
 */
export async function generateSupportingCharacters({
  apiSettings,
  novelCreateMaxTokens,
  novelName,
  intro,
  framework,
  existingCast = [],
  loreEntries = [],
  signal,
  recentReplyContent,
  currentChapter,
  nsfwEnabled = false,
  onUsage,
  styleProfile,
  worldContext,
  sourceSections,
  candidateHints,
}: {
  apiSettings: ApiSettings;
  novelCreateMaxTokens?: number;
  novelName: string;
  intro?: string;
  framework: Omit<NovelFrameworkDraft, 'cast'>;
  existingCast?: NovelCastCharacter[];
  recentReplyContent: string;
  /** 当前章节标题（如"第一章"），用于给生成角色打来源标签。 */
  currentChapter?: string;
  /** 是否 NSFW 模式——控制隐私词条生成。 */
  nsfwEnabled?: boolean;
  /** 回调本次生成 token 用量（供 UI 统计）。 */
  onUsage?: (usage: CreateAiUsage) => void;
  /** 已有小说的文风画像（续写分析产物），注入生成提示词。 */
  styleProfile?: NovelStyleProfile | null;
  /** 当前快穿世界完整设定。 */
  worldContext?: string;
  /** 正文导入时按来源分段，避免把整篇正文交给一次模型调用。 */
  sourceSections?: SupportingCharacterSourceSection[];
  /** 已有正文分析提供的候选人物；提供后跳过候选识别调用。 */
  candidateHints?: SupportingCharacterCandidate[];
  loreEntries?: NovelLoreEntry[];
  signal?: AbortSignal;
}): Promise<NovelCastCharacter[]> {
  if (sourceSections?.length || candidateHints?.length) {
    return generateSupportingCharactersByEvidence({
      apiSettings,
      novelCreateMaxTokens,
      novelName,
      intro,
      framework,
      existingCast,
      loreEntries,
      signal,
      recentReplyContent,
      currentChapter,
      nsfwEnabled: nsfwEnabled === true,
      onUsage,
      styleProfile,
      worldContext,
      sourceSections,
      candidateHints,
    });
  }

  const workIntro = intro?.trim() || '';
  const castNames = existingCast
    .map((item) => item.name.trim())
    .filter(Boolean);
  const castSummary = castNames.length
    ? `已有角色：${castNames.join('、')}`
    : '（暂无角色）';
  const styleProfileBlock = formatStyleProfileForPrompt(styleProfile);

  const allowNsfw = nsfwEnabled === true;

  const systemPrompt = buildSupportingCharacterGenerationSystemPrompt(allowNsfw);

  const userContent = [
    `【小说名称】${novelName.trim() || '未命名'}`,
    workIntro ? `【作品介绍】${workIntro}` : '',
    `【世界与主角框架】\n${JSON.stringify(framework, null, 2)}`,
    castSummary,
    styleProfileBlock,
    worldContext?.trim() ? `【当前快穿世界完整设定】\n${worldContext.trim()}` : '',
    `【正文片段】\n${recentReplyContent.slice(0, 4000)}`,
    '请从正文中提取应建档的配角，并为每位生成完整设定。',
  ]
    .filter(Boolean)
    .join('\n\n');

  const { raw, usage } = await requestCreateCompletion({
    apiSettings,
    maxTokens: resolveNovelCreateMaxTokens(novelCreateMaxTokens, 8000),
    temperature: Math.min(apiSettings.temperature, 0.75),
    purpose: NOVEL_CREATE_USAGE_TASKS.supporting,
    systemPrompt,
    userContent,
    validate: (text) => {
      const parsed = extractJsonArray(text);
      return Array.isArray(parsed) && parsed.some((item) => isPlainObject(item) && isPlainObject(item.cast) && typeof item.cast.name === 'string' && item.cast.name.trim().length > 0);
    },
  });

  const parsed = extractJsonArray(raw) as CharacterGenerationAiPayload[];

  if (!Array.isArray(parsed) || parsed.length === 0) {
    throw new Error('未检测到可建档的配角。');
  }

  const reservedNames = new Set(castNames.map((n) => n.toLowerCase()));
  const timestamp = Date.now();

  const generated = parsed
    .filter((item) =>
      typeof item === 'object' &&
      item !== null &&
      typeof item.cast?.name === 'string' &&
      item.cast.name.trim().length > 0,
    )
    .filter((item) => {
      const name = item.cast!.name!.trim();
      if (reservedNames.has(name.toLowerCase())) {
        return false;
      }
      if (/^[0-9一二三四五六七八九十百千万亿]+/.test(name) && name.length <= 4) {
        return false;
      }
      if (name.length > 20) {
        return false;
      }
      return true;
    })
    .map((item) => {
      const cast = item.cast!;
      const name = cast.name!.trim();
      const relations = normalizeAiRelations(cast.relations) ?? [];
      const base: NovelCastCharacter = {
        id: `supporting-${timestamp}-${Math.random().toString(36).slice(2, 9)}`,
        name,
        aliases: normalizeAliases(cast.aliases)
          .filter((alias) => alias.toLowerCase() !== name.toLowerCase())
          .slice(0, 6),
        gender: typeof cast.gender === 'string' ? cast.gender.trim() : '',
        profession: typeof cast.profession === 'string' ? cast.profession.trim() : '',
        age: typeof cast.age === 'string'
          ? cast.age.trim()
          : typeof cast.age === 'number'
            ? String(cast.age)
            : '',
        height: typeof cast.height === 'string'
          ? cast.height.trim()
          : typeof cast.height === 'number'
            ? String(cast.height)
            : '',
        weight: typeof cast.weight === 'string'
          ? cast.weight.trim()
          : typeof cast.weight === 'number'
            ? String(cast.weight)
            : '',
        birthplace: typeof cast.birthplace === 'string' ? cast.birthplace.trim() : '',
        affiliation: typeof cast.affiliation === 'string' ? cast.affiliation.trim() : '',
        appearance: typeof cast.appearance === 'string' ? cast.appearance.trim() : '',
        personality: typeof cast.personality === 'string' ? cast.personality.trim() : '',
        speechStyle: typeof cast.speechStyle === 'string' ? cast.speechStyle.trim() : '',
        background: typeof cast.background === 'string' ? cast.background.trim() : '',
        motive: typeof cast.motive === 'string' ? cast.motive.trim() : '',
        strengths: typeof cast.strengths === 'string' ? cast.strengths.trim() : '',
        weaknesses: typeof cast.weaknesses === 'string' ? cast.weaknesses.trim() : '',
        isProtagonist: false,
        generatedFromReply: true,
        sourceChapter: currentChapter?.trim() || undefined,
        relations,
        portraitUri: '',
      };
      const dossierV2 = mergeCharacterDossierV2(undefined, item.dossierV2, base, {
        includePrivate: allowNsfw,
      });
      const withDossier = { ...base, dossierV2 };
      return {
        ...withDossier,
        aiSummary: normalizeCharacterAiSummary(item.aiSummary, withDossier, dossierV2),
      } satisfies NovelCastCharacter;
    });

  onUsage?.(usage);
  return generated;
}

function extractJsonArray(raw: string): unknown[] | null {
  return extractAiJsonArray(raw);
}

