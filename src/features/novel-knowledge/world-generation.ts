import { requestCompletionWithUsage } from '@/services/llm';
import { buildLoreCharacterContext } from '@/services/novel-lore-character-context';
import type { ApiSettings, Novel, NovelLoreEntry } from '@/types/tavern';
import { extractAiJsonObject } from '@/utils/ai-json';
import { mergeIntroForDisplay } from '@/utils/novel-intro';
import { ensureNovelLoreEntries, getLoreSummaryStatus, getNovelLoreCollections, resolveLoreCollectionId } from '@/utils/novel-lore';
import { canUseGenerationContext } from './generation-source-context';
import { repeatsWorldOverview, usageOf, WORLD_MECHANICS_INSTRUCTIONS } from './lore-generation';
import { assertNoNameCollisions, deepenLoreSeeds, LoreDeepeningPartialError } from './lore-deepening';

export type WorldDraft = Pick<Novel, 'worldName' | 'worldEra' | 'gameRules'>;
export type WorldGenerationMode = 'world' | 'organize';
export type WorldGenerationSource = Pick<Novel,
  'id' | 'name' | 'shortIntro' | 'detailedIntro' | 'outline' | 'loreEntries' | 'cast' | 'novelStoryAnalysis' | 'loreCollections' | 'hiddenLoreCollectionIds'
> & WorldDraft;
export type WorldSeed = { type: NovelLoreEntry['type']; name: string; aliases: string[]; brief: string };

export const WORLD_GENERATION_PURPOSE = 'create-world';
const ORGANIZE_DEFAULT_BRIEF = '基于现有世界背景整理尚未建档的设定条目。';

const SYSTEM_PROMPT = `你是小说世界构建助手。先规划一个连贯的世界框架，再列出值得深化的设定种子。只输出一个合法 JSON 对象：
{"worldName":"世界名称","worldEra":"叙事背景与当前处境","gameRules":"作者明确的硬性约束","entries":[{"type":"world|location|faction|item|lore|custom","name":"设定名称","aliases":["别名"],"brief":"深化方向"}]}
以作者本次要求、当前作品的简介、总纲和已保存设定确定题材、故事规模与叙事形式，不预设作品属于某种题材或采用某种主角结构。保留资料中已明确的名称、数量、关系、顺序和基调；未明确的人物身份与归属保持未定，不从人物数量推导组织数量或一一对应关系。世界生成模式可以合理补全符合作者意图的世界细节；整理模式只能识别已有资料，不创造新内容。
worldEra 只承载叙事背景：时代、生活环境、故事起点、当前处境、活动空间、历史矛盾和日常状态。可以在背景中提及机制或制度作为上下文，但不要在此重复完整档案。
entries 必须覆盖资料中明确且可独立建档的设定：明确列出的群体或成员逐一纳入；location 类型覆盖每个命名的区域、地域和重要地点；faction 类型覆盖每个具体组织；lore 类型只覆盖地方历史、风俗、传闻等局部设定，不重复 world 的全局规则。${WORLD_MECHANICS_INSTRUCTIONS}世界生成模式可在这些边界内补全相关设定，整理模式不得补齐资料没有依据的内容。不得把已保存条目或其别名作为同一分类的新种子名称或别名。设定正文只写世界内部的事实，不把人物的叙事作用写成世界设定。
gameRules 只保留作者明确提出的硬性写作约束，不把你的建议写成规则；世界内部事实不提前推进总纲尚未发生的后期危机，不生成章纲或正文。地区命名不要把东、南、西、北、中央、发展区等方位或功能词直接当作专名；作者明确指定的名称照录，其余原创地区结合历史、地貌、文化或当地意象拟定有辨识度的专名，方位和功能写入 brief 或档案描述。只输出 JSON，不输出解释或 Markdown。`;

export function isWorldSeed(value: unknown): value is WorldSeed {
  if (!value || typeof value !== 'object') return false;
  const row = value as Record<string, unknown>;
  return typeof row.type === 'string' && ['world', 'location', 'faction', 'item', 'lore', 'custom'].includes(row.type)
    && typeof row.name === 'string' && Boolean(row.name.trim())
    && Array.isArray(row.aliases) && row.aliases.every((alias) => typeof alias === 'string')
    && typeof row.brief === 'string' && Boolean(row.brief.trim());
}

function isUniqueSeedList(entries: WorldSeed[]) {
  const names = new Set<string>();
  return entries.every((entry) => namesOf(entry).every((name) => {
    if (names.has(name)) return false;
    names.add(name);
    return true;
  }));
}

function isPlanningPayload(value: unknown, mode: WorldGenerationMode): value is WorldDraft & { entries: WorldSeed[] } {
  if (mode === 'organize') {
    if (!value || typeof value !== 'object') return false;
    const entries = (value as { entries?: unknown }).entries;
    return Array.isArray(entries) && entries.every(isWorldSeed)
      && isUniqueSeedList(entries);
  }
  if (!isWorldDraft(value)) return false;
  const entries = (value as { entries?: unknown }).entries;
  return Array.isArray(entries) && entries.every(isWorldSeed)
    && isUniqueSeedList(entries);
}

function isWorldDraft(value: unknown): value is WorldDraft {
  if (!value || typeof value !== 'object') return false;
  const row = value as Record<string, unknown>;
  return typeof row.worldName === 'string' && Boolean(row.worldName.trim())
    && typeof row.worldEra === 'string' && Boolean(row.worldEra.trim())
    && typeof row.gameRules === 'string';
}

function normalizeKey(value: string) {
  return value.trim().toLocaleLowerCase();
}

function namesOf(entry: Pick<NovelLoreEntry, 'name' | 'aliases'>) {
  return [...new Set([entry.name, ...entry.aliases].map(normalizeKey).filter(Boolean))];
}

function assertSeeds(seeds: WorldSeed[], existing: NovelLoreEntry[]) {
  assertNoNameCollisions(seeds, existing);
}

function usageAdd(total: ReturnType<typeof usageOf>, next: ReturnType<typeof usageOf>) {
  return {
    promptTokens: total.promptTokens + next.promptTokens,
    completionTokens: total.completionTokens + next.completionTokens,
    modelId: next.modelId ?? total.modelId,
  };
}

/** Only material useful to world construction is sent, never the whole novel/session. */
export function buildWorldGenerationContext(novel: WorldGenerationSource, brief: string): string {
  const outline = novel.outline?.summary ?? '';
  const allLore = ensureNovelLoreEntries(novel);
  const lore = allLore
    .filter((entry) => !entry.stale)
    .map(({ type, name, aliases, content }) => ({ type, name, aliases, content }));
  return JSON.stringify({
    novelId: novel.id,
    novelName: novel.name,
    intro: mergeIntroForDisplay(novel.shortIntro, novel.detailedIntro),
    mainOutline: outline,
    currentWorld: { worldName: novel.worldName, worldEra: novel.worldEra, gameRules: novel.gameRules },
    savedLore: lore,
    reservedLoreNames: allLore.flatMap((entry) => [entry.name, ...entry.aliases]),
    relevantCharacters: buildLoreCharacterContext({ source: novel, query: [brief, outline, novel.worldEra].join('\n') }),
  }, null, 2);
}

function formatSavedLore(novel: WorldGenerationSource) {
  return ensureNovelLoreEntries(novel).filter((entry) => !entry.stale).map(({ type, name, aliases, content }) => ({
    type, name, aliases, content,
  }));
}

function isCoverageAuditPayload(value: unknown): value is { entries: WorldSeed[] } {
  if (!value || typeof value !== 'object') return false;
  const entries = (value as { entries?: unknown }).entries;
  return Array.isArray(entries) && entries.every(isWorldSeed) && isUniqueSeedList(entries);
}

function coverageAuditContext(novel: WorldGenerationSource, draft: WorldDraft, planned: WorldSeed[], brief: string) {
  return JSON.stringify({
    sourceWorld: draft,
    authorRequest: brief,
    previousWorld: { worldName: novel.worldName, worldEra: novel.worldEra, gameRules: novel.gameRules },
    sourceRole: 'sourceWorld 是本次待归档的背景；previousWorld 用于检查未被作者要求修改的已有设定是否遗漏，不把作者已明确替换的旧设定重新补回。',
    mainOutline: novel.outline?.summary ?? '',
    outlineRole: '总纲只提供作者约束、方向和连续性；总纲后期事件不是当前背景事实，不得据此生成已发生的档案。',
    relevantCharacters: buildLoreCharacterContext({ source: novel, query: [novel.outline?.summary ?? '', novel.worldEra].join('\n') }),
    existingRecords: formatSavedLore(novel),
    plannedSeeds: planned,
  }, null, 2);
}

function assertOrganizeWorld(novel: WorldGenerationSource, draft: WorldDraft) {
  if (draft.worldName.trim() !== novel.worldName.trim() || draft.worldEra.trim() !== novel.worldEra.trim()
    || draft.gameRules.trim() !== novel.gameRules.trim()) {
    throw new Error('整理模式不能改写已保存的世界，请重试。');
  }
}

export function prepareWorldGenerationPatch({ novel, brief, sourceContext, draft, entries, mode = 'world' }: {
  novel: WorldGenerationSource;
  brief: string;
  sourceContext: string;
  draft: WorldDraft;
  entries?: NovelLoreEntry[];
  mode?: WorldGenerationMode;
}): WorldDraft & { loreEntries?: NovelLoreEntry[] } {
  if (!canUseGenerationContext(sourceContext, buildWorldGenerationContext(novel, brief))) {
    throw new Error('参考的作品资料已发生变化，请保留需要的草稿文字，返回要求页重新生成。');
  }
  if (mode === 'organize') {
    if (!draft || typeof draft.worldEra !== 'string' || !draft.worldEra.trim()) throw new Error('整理模式需要先保存世界背景。');
  } else if (!isWorldDraft(draft)) {
    throw new Error('请填写世界名称和世界背景后再采纳。');
  }
  const patch: WorldDraft & { loreEntries?: NovelLoreEntry[] } = mode === 'organize'
    ? { worldName: novel.worldName.trim(), worldEra: novel.worldEra.trim(), gameRules: novel.gameRules.trim() }
    : { worldName: draft.worldName.trim(), worldEra: draft.worldEra.trim(), gameRules: draft.gameRules.trim() };
  if (entries?.length) {
    const collections = getNovelLoreCollections(novel.loreCollections, novel.hiddenLoreCollectionIds);
    if (!collections.length) throw new Error('请先新建或恢复一个分类，再保存档案。');
    if (entries.some((entry) => !entry.name.trim() || !entry.content.trim()
      || (entry.type !== 'item' && (!entry.aiSummary || getLoreSummaryStatus(entry) !== 'ready')))) {
      throw new Error('请为所有选中的设定补全完整档案和有效 AI 摘要后再采纳。');
    }
    const existing = ensureNovelLoreEntries(novel);
    const existingIds = new Set(existing.map((entry) => entry.id));
    const entryIds = new Set<string>();
    for (const entry of entries) {
      if (!entry.id.trim() || existingIds.has(entry.id) || entryIds.has(entry.id)) {
        throw new Error('待保存的设定条目 ID 无效或重复，请重新生成。');
      }
      entryIds.add(entry.id);
    }
    assertNoNameCollisions(entries, existing);
    patch.loreEntries = [...existing, ...entries.map((entry) => ({ ...entry, collectionId: resolveLoreCollectionId(entry, collections) }))];
  }
  return patch;
}

export async function generateNovelWorld({ novel, brief, apiSettings, maxTokens, signal, mode = 'world', onProgress, continuation }: {
  novel: WorldGenerationSource;
  brief: string;
  apiSettings: ApiSettings;
  maxTokens: number;
  signal?: AbortSignal;
  mode?: WorldGenerationMode;
  onProgress?: (message: string) => void;
  continuation?: { draft: WorldDraft; entries: NovelLoreEntry[]; sourceContext: string; originalBrief: string };
}) {
  const effectiveBrief = brief.trim() || (mode === 'organize' && !continuation ? ORGANIZE_DEFAULT_BRIEF : '');
  if (!effectiveBrief) throw new Error('请先填写世界构建要求。');
  if (!getNovelLoreCollections(novel.loreCollections, novel.hiddenLoreCollectionIds).length) {
    throw new Error('请先新建或恢复一个分类，再生成世界观与档案。');
  }
  if (mode === 'organize' && !novel.worldEra.trim()) throw new Error('整理模式需要先保存世界背景。');
  const sourceContext = buildWorldGenerationContext(novel, continuation?.originalBrief ?? effectiveBrief);
  if (continuation && !canUseGenerationContext(continuation.sourceContext, sourceContext)) {
    throw new Error('参考的作品资料已发生变化，请返回要求页重新生成。');
  }
  const generationNovel = continuation ? {
    ...novel,
    ...continuation.draft,
    loreEntries: [...novel.loreEntries, ...continuation.entries],
  } : novel;
  const existing = ensureNovelLoreEntries(generationNovel);
  function readPlan(value: unknown) {
    if (mode === 'organize') {
      if (!isCoverageAuditPayload(value)) return;
      return { entries: value.entries, draft: { worldName: novel.worldName.trim(), worldEra: novel.worldEra.trim(), gameRules: novel.gameRules.trim() } };
    }
    if (continuation) {
      if (!isCoverageAuditPayload(value)) return;
      const additions = value as { worldEraAddition?: unknown; gameRulesAddition?: unknown };
      if (typeof additions.worldEraAddition !== 'string' || typeof additions.gameRulesAddition !== 'string') return;
      const original = continuation.draft;
      return { entries: value.entries, draft: { ...original,
        worldEra: [original.worldEra, additions.worldEraAddition.trim()].filter(Boolean).join('\n\n'),
        gameRules: [original.gameRules, additions.gameRulesAddition.trim()].filter(Boolean).join('\n\n'),
      } };
    }
    if (!isPlanningPayload(value, 'world')) return;
    return { entries: value.entries, draft: { worldName: value.worldName.trim(), worldEra: value.worldEra.trim(), gameRules: value.gameRules.trim() } };
  }
  onProgress?.('正在规划世界框架和设定种子…');
  const planResult = await requestCompletionWithUsage({
    apiSettings: { ...apiSettings, streamingEnabled: false, continuationOnTruncation: false },
    purpose: WORLD_GENERATION_PURPOSE, maxTokens, signal, responseFormat: 'json', allowPartialJson: false,
    validateJson: (value) => {
      const plan = readPlan(value);
      if (!plan) return false;
      try {
        assertNoNameCollisions(plan.entries, existing);
        return true;
      } catch {
        return false;
      }
    },
    messages: [
      { role: 'system', content: mode === 'organize'
        ? `${SYSTEM_PROMPT}\n本次是整理模式：上述世界框架要求只用于核对已有背景，不重新生成世界。输出格式改为 {"entries":[{"type":"类型","name":"名称","aliases":[],"brief":"深化方向"}]}，不要输出 worldName、worldEra、gameRules。只识别已有背景中尚未建档的设定，不为凑数创造新的地点、组织或规则。`
         : continuation ? SYSTEM_PROMPT + '\n本次追加的输出格式改为 {"worldEraAddition":"仅新增背景段落","gameRulesAddition":"仅新增作者明确指定的写作约束","entries":[]}。没有要追加的字段用空字符串或空数组。保留既有背景与档案，只返回本轮增量。' : SYSTEM_PROMPT },
      { role: 'user', content: `${continuation ? '【原始构想】\n' + continuation.originalBrief + '\n\n' : ''}【作者要求】\n${effectiveBrief}\n\n【已保存参考资料】\n${buildWorldGenerationContext(generationNovel, effectiveBrief)}\n\n${continuation ? '这是对上一轮草稿的追加生成。只补充作者本轮要求中缺少的世界细节和新分类档案，上一轮世界名称、背景、写作约束及档案均已确定，不要重写、替换或重复它们。' : ''}\n${mode === 'organize' ? '整理模式：只输出 entries，世界名称、世界背景和写作约束沿用已保存版本。' : ''}` },
    ],
  });
  const planned = readPlan(extractAiJsonObject(planResult.content));
  if (!planned) throw new Error('模型未返回完整的世界框架或追加内容，请重试。');
  const { draft } = planned;
  if (mode === 'organize') assertOrganizeWorld(novel, draft);
  assertSeeds(planned.entries, existing);
  let usage = usageOf(planResult);
  onProgress?.('正在核对遗漏…');
  const auditResult = await requestCompletionWithUsage({
    apiSettings: { ...apiSettings, streamingEnabled: false, continuationOnTruncation: false },
    purpose: `${WORLD_GENERATION_PURPOSE}-coverage-audit`, maxTokens, signal, responseFormat: 'json', allowPartialJson: false,
    validateJson: (value) => {
      if (!isCoverageAuditPayload(value)) return false;
      try {
        assertNoNameCollisions(value.entries, [...existing, ...planned.entries]);
        return true;
      } catch {
        return false;
      }
    },
    messages: [
      { role: 'system', content: `你是世界设定覆盖审计助手。只输出 JSON：{"entries":[{"type":"world|location|faction|item|lore|custom","name":"设定名称","aliases":["别名"],"brief":"深化方向"}]}。当前世界背景是盘点来源，必须以 worldEra 与当前已保存档案中的事实为准。总纲只提供作者约束、方向和连续性；总纲后期事件不是当前背景事实，不得把尚未发生的事件、危机或剧情节点生成档案。对照资料、总纲、已有记录和已规划种子，找出仍未覆盖的明确设定，只返回缺失种子；已有记录或已规划种子不重复返回。总述中提到多个区域不等于已有档案，只有独立记录的名称或真实别名匹配才算该区域已覆盖。逐一检查资料中明确列出的群体成员；检查每个命名区域、地域、重要地点和具体组织。${WORLD_MECHANICS_INSTRUCTIONS}地方历史、风俗、传闻归入 lore，不把全局规则重复归入 lore。没有资料依据的内容不要创造，没有缺失内容时 entries 可为空。` },
      { role: 'user', content: coverageAuditContext(generationNovel, draft, planned.entries, effectiveBrief) },
    ],
  });
  const audited = extractAiJsonObject(auditResult.content) as unknown;
  if (!isCoverageAuditPayload(audited)) throw new Error('模型未返回有效的设定覆盖审计结果，请重试。');
  try {
    assertNoNameCollisions(audited.entries, [...existing, ...planned.entries]);
  } catch {
    throw new Error('设定覆盖审计返回了重复或冲突的种子，请重试。');
  }
  const seeds = [...planned.entries, ...audited.entries];
  let auditUsage = usageOf(auditResult);
  usage = usageAdd(usage, auditUsage);
  let warning: string | undefined;
  let deepened: Awaited<ReturnType<typeof deepenLoreSeeds>>;
  try {
    deepened = await deepenLoreSeeds({
      seeds,
      existing,
      apiSettings,
      maxTokens,
      signal,
      purpose: WORLD_GENERATION_PURPOSE,
      request: effectiveBrief,
      userContext: {
        world: draft,
        mainOutline: novel.outline?.summary ?? '',
        relevantCharacters: buildLoreCharacterContext({ source: generationNovel, query: [effectiveBrief, generationNovel.outline?.summary ?? '', generationNovel.worldEra].join('\n') }),
        savedLore: formatSavedLore(generationNovel),
      },
      onProgress,
    });
  } catch (error) {
    if (!(error instanceof LoreDeepeningPartialError)) throw error;
    deepened = { entries: error.completedEntries, usage: error.completedUsage };
    warning = '已保留 ' + deepened.entries.length + ' 条完成的档案。' + error.message;
  }
  const generated = deepened.entries.filter(entry => !repeatsWorldOverview(entry, draft));
  usage = usageAdd(usage, deepened.usage);
  return { draft, sourceContext, brief: continuation?.originalBrief ?? effectiveBrief, usage, warning, entries: continuation ? [...continuation.entries, ...generated] : generated, mode };
}
