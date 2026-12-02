import { assertNoNameCollisions, deepenLoreSeeds, LoreDeepeningPartialError } from './lore-deepening';
import { requestCompletionWithUsage } from '@/services/llm';
import type { ApiSettings, NovelLoreEntry } from '@/types/tavern';
import { extractAiJsonObject } from '@/utils/ai-json';
import { generateId } from '@/utils/helpers';
import { buildLoreSummarySourceHash, ensureNovelLoreEntries, getNovelLoreCollections, resolveLoreCollectionId } from '@/utils/novel-lore';
import { repeatsWorldOverview, usageOf, WORLD_MECHANICS_INSTRUCTIONS, type LoreGenerationUsage } from './lore-generation';
import { buildCollectionExpansionContext } from './collection-expansion-save';
import { canUseGenerationContext } from './generation-source-context';
import { isWorldSeed, type WorldGenerationSource, type WorldSeed } from './world-generation';

export type ExpansionSeed = WorldSeed & { id: string; revisionDirection?: string };
export type ExpansionGroup = { label: string; exactCount: number; memberNames: string[] };
export type ExpansionPlan = {
  seeds: ExpansionSeed[];
  brief: string;
  collectionId: string;
  sourceContext: string;
  groups?: ExpansionGroup[];
  followUps?: string[];
};

export class CollectionExpansionPartialError extends Error {
  completedEntries: NovelLoreEntry[];
  completedUsage: LoreGenerationUsage;
  constructor(message: string, completedEntries: NovelLoreEntry[], completedUsage: LoreGenerationUsage) {
    super(message);
    this.name = 'CollectionExpansionPartialError';
    this.completedEntries = completedEntries;
    this.completedUsage = completedUsage;
  }
}

function readGroups(raw: unknown, availableNames: Set<string>): ExpansionGroup[] {
  if (!Array.isArray(raw)) throw new Error('模型没有返回有效的数量分组。');
  return raw.map(group => {
    if (!group || typeof group.label !== 'string' || !group.label.trim() || !Number.isSafeInteger(group.exactCount)
      || group.exactCount < 1 || !Array.isArray(group.memberNames) || group.memberNames.length !== group.exactCount
      || !group.memberNames.every((name: unknown) => typeof name === 'string' && availableNames.has(name))) {
      throw new Error('数量分组与词条名单不一致，请重新生成。');
    }
    if (new Set(group.memberNames).size !== group.exactCount) throw new Error('同一分组内的成员重名。');
    return { label: group.label.trim(), exactCount: group.exactCount, memberNames: group.memberNames.slice() };
  });
}

// Recognize unambiguous requests for an enumerated set. Population, dates, distances and approximate quantities stay in the brief.
function requestedCounts(brief: string) {
  const digits = '零一二三四五六七八九';
  const groups = /(包含|下辖|划分为|分为|最强的?(?:有|是|为)?|生成|列出|设计|创建|补全|补充|新增|增加|追加|再加|再写|再补|补上)\s*([1-9]\d*|[一二两三四五六七八九十]+)\s*(?:个|座|所|家|处|条|大|支|间)(?!左右|以上|以下|月|世纪|年|星期)/gu;
  function numberOf(n: string) {
    if (/^\d+$/.test(n)) return Number(n);
    if (!n.includes('十')) return digits.indexOf(n);
    const [tens, units] = n.split('十');
    return (tens ? digits.indexOf(tens) : 1) * 10 + (units ? digits.indexOf(units) : 0);
  }
  return [...brief.matchAll(groups)].map(([, verb, number]) => ({
    count: numberOf(number.replace(/两/g, '二')), additional: /^(补充|新增|增加|追加|再加|再写|再补|补上)$/.test(verb),
  })).filter(({ count }) => count > 1);
}

const PLANNING_INSTRUCTIONS = [
  '你是小说世界设定编辑。作者给出基座，你来补齐留白。作者明确的数量、成员、层级和名称是硬约束；保留既有世界事实，按题材发散命名、功能、差异和关系。',
  '只交付目标分类的可独立建档词条，brief 写清上级、特点和与其他词条的联系。其他分类的同名实体可沿用既有名字并从当前分类视角描写。',
  '区分背景规模、要求逐一建档的子集和额外实体。指定成员计入其组，额外实体另列。作者提供的名称照录；功能称谓另拟专名时，把原称谓收入 aliases，便于检索。只指定最强一组时无需在组内排名。',
  '只输出 JSON。新建格式 {"seeds":[{"type":"目标分类默认类型","name":"名称","aliases":[],"brief":"功能与关系"}],"groups":[]}。有确切数量要求时，groups 逐组填写 label、exactCount 和 memberNames；成员名单必须和数量吻合，可包含本分类已保存词条。没有数量约束时返回空数组。',
  '重做时仅返回 replacing 指定的席位；每条增加 replaceId，逐一保留原 id 对应的类型、所属组与其余成员关系。补充要求只作用于所选。作者未要求改名时可保留旧名。此时 groups 由程序沿用。'
].join('\n');

type PlanArgs = {
  novel: WorldGenerationSource; collectionId: string; brief: string; apiSettings: ApiSettings; maxTokens: number;
  signal?: AbortSignal; previous?: ExpansionPlan; replaceIds?: string[]; instruction?: string; existingTargets?: NovelLoreEntry[];
  append?: boolean; reviewedEntries?: NovelLoreEntry[];
};

export async function planCollectionExpansion({ novel, collectionId, brief, apiSettings, maxTokens, signal, previous, replaceIds, instruction, existingTargets = [], append = false, reviewedEntries = [] }: PlanArgs) {
  const collections = getNovelLoreCollections(novel.loreCollections, novel.hiddenLoreCollectionIds);
  const defaultType = collections.find(row => row.id === collectionId)?.defaultType;
  if (!defaultType) throw new Error('目标分类已删除，请重新选择。');
  const originalBriefs = [...new Set(existingTargets.map(entry => entry.expansionOrigin?.brief).filter(Boolean))];
  const base = previous?.brief || brief.trim() || originalBriefs.join('\n')
    || (existingTargets.length ? '沿用已有档案与世界背景，重做所选词条。' : '');
  if (!base) throw new Error('请先填写扩展构想。');
  const sourceContext = buildCollectionExpansionContext(novel, collectionId, base);
  if (previous && (!canUseGenerationContext(previous.sourceContext, sourceContext) || previous.collectionId !== collectionId)) {
    throw new Error('作品设定或分类已变化，请重新规划。');
  }
  if (append && (!previous || !instruction?.trim() || replaceIds?.length)) throw new Error('请填写本轮补充要求。');
  const scoped = ensureNovelLoreEntries(novel).filter(entry => resolveLoreCollectionId(entry, collections) === collectionId);
  if (existingTargets.some(entry => !scoped.some(saved => saved.id === entry.id && !saved.locked))) {
    throw new Error('重做目标已被锁定、删除或移动，请重新选择。');
  }
  const ids = append ? [] : replaceIds ?? existingTargets.map(entry => entry.id);
  const targetIds = new Set(ids);
  const candidates = previous?.seeds ?? existingTargets;
  const targets = candidates.filter(entry => targetIds.has(entry.id));
  if (targets.length !== ids.length || targetIds.size !== ids.length || (previous && !append && !targets.length)) {
    throw new Error('请选择本轮要重做的有效词条。');
  }
  const fixed = scoped.filter(entry => !targetIds.has(entry.id));
  const savedTargetIds = new Set(existingTargets.map(entry => entry.id));

  function read(value: unknown): { seeds: ExpansionSeed[]; groups: ExpansionGroup[] } {
    const payload = value as { seeds?: unknown; groups?: unknown } | null;
    if (!Array.isArray(payload?.seeds) || !payload.seeds.length || !payload.seeds.every(isWorldSeed)) {
      throw new Error('模型没有返回完整词条清单，请重新生成。');
    }
    if (targets.length && payload.seeds.length !== targets.length) throw new Error('重做条数与所选词条数不一致。');
    const replacements = new Map<string, ExpansionSeed>();
    const proposed = payload.seeds.map(raw => {
      const key = (raw as WorldSeed & { replaceId?: string }).replaceId ?? (targets.length === 1 ? targets[0].id : undefined);
      const target = targets.find(entry => entry.id === key);
      if (targets.length && (!target || replacements.has(target.id))) throw new Error('重做结果没有逐一对应所选词条。');
      if (raw.type !== (target?.type ?? defaultType)) throw new Error('模型返回了其他类型的词条。');
      const priorDirection = target && previous?.seeds.find(seed => seed.id === target.id)?.revisionDirection;
      const revisionDirection = [priorDirection, !append && instruction?.trim()].filter(Boolean).join('\n');
      const seed = { id: target?.id ?? generateId('expansion-seed'), type: raw.type, name: raw.name.trim(),
        aliases: raw.aliases.map(alias => alias.trim()).filter(Boolean), brief: raw.brief.trim(),
        ...(revisionDirection ? { revisionDirection } : {}) };
      if (target) replacements.set(target.id, seed);
      return seed;
    });
    const seeds = append && previous ? [...previous.seeds, ...proposed] : previous ? previous.seeds.map(seed => replacements.get(seed.id) ?? seed)
      : targets.length ? targets.map(target => replacements.get(target.id)!) : proposed;
    assertNoNameCollisions(seeds, fixed.filter(entry => !savedTargetIds.has(entry.id)));
    if (append) assertNoNameCollisions(proposed, reviewedEntries);
    const names = new Set([...seeds, ...fixed].map(entry => entry.name));
    if (previous && !append) {
      const renamed = new Map(targets.map(entry => [entry.name, replacements.get(entry.id)!.name]));
      const updatedGroups = (previous.groups ?? []).map(group => ({
        ...group, memberNames: group.memberNames.map(name => renamed.get(name) ?? name),
      }));
      return { seeds, groups: readGroups(updatedGroups, names) };
    }
    if (targets.length) return { seeds, groups: [] };
    const groups = readGroups(payload.groups ?? [], names);
    const addedNames = new Set(proposed.map(seed => seed.name));
    if (append && groups.some(group => !group.memberNames.some(name => addedNames.has(name)))) {
      throw new Error('本轮分组没有新增成员，请重新生成。');
    }
    const combinedGroups = append ? [...(previous?.groups ?? []), ...groups] : groups;
    for (const { count, additional } of requestedCounts(append ? instruction! : base)) {
      if (!combinedGroups.some(group => group.exactCount === count && (!append || !additional || group.memberNames.every(name => addedNames.has(name))))) {
        throw new Error('清单没有覆盖作者指定的 ' + count + ' 个成员，请重新生成。');
      }
    }
    return { seeds, groups: combinedGroups };
  }

  const result = await requestCompletionWithUsage({
    apiSettings: { ...apiSettings, streamingEnabled: false, continuationOnTruncation: false },
    purpose: 'expand-collection', maxTokens, signal, responseFormat: 'json', allowPartialJson: false,
    validateJson: value => { try { read(value); return true; } catch { return false; } },
    messages: [
      { role: 'system', content: defaultType === 'location'
        ? PLANNING_INSTRUCTIONS + '\n城市按区划、居民生活和城市规模展开。大学、医院、交通节点等设施分别写明所在区和服务关系，设施不占区划名额。宗门等组织从山门、驻地或疆域的角度入册，给每处据点明确方位和有区别的地理特点。地区命名时保留作者明确给出的名称；需要补充的新地区要根据当地地貌、历史、产业、文化或传说创造有辨识度的专名，不要只用东、南、西、北、中央、内、外等方位词，或把“市中心区”“发展区”“乡下区”这类位置与功能描述直接当作新名称，方位和功能写入 brief。'
        : defaultType === 'world'
          ? PLANNING_INSTRUCTIONS + '\n' + WORLD_MECHANICS_INSTRUCTIONS
          : PLANNING_INSTRUCTIONS },
      { role: 'user', content: JSON.stringify({ ...JSON.parse(sourceContext), originalBriefs,
        previous: previous ? { seeds: previous.seeds, groups: previous.groups, followUps: previous.followUps } : undefined,
        ...(append ? { task: '追加生成：按本轮补充要求只返回新词条和涉及新成员的分组。此前清单、手动修改、既有档案与原分组均已保留，勿复述或替换。新增数量只计本轮；明确要求总数时才计入已有成员。',
          reviewedDossiers: reviewedEntries.map(({ name, aliases, aiSummary }) => ({ name, aliases, summary: aiSummary?.text })) } : {}),
        replacing: targets, instruction: instruction?.trim() }) },
    ],
  });
  const followUps = append ? [...(previous?.followUps ?? []), instruction!.trim()] : previous?.followUps;
  const plan = { ...read(extractAiJsonObject(result.content)), sourceContext, brief: base, collectionId, followUps };
  return { plan, usage: usageOf(result) };
}

export async function fleshOutCollectionExpansion({ novel, plan, selectedIds, apiSettings, maxTokens, signal, onProgress, reviewedEntries = [] }: {
  novel: WorldGenerationSource; plan: ExpansionPlan; selectedIds: string[]; apiSettings: ApiSettings;
  maxTokens: number; signal?: AbortSignal; onProgress?: (message: string) => void; reviewedEntries?: NovelLoreEntry[];
}): Promise<{ entries: NovelLoreEntry[]; usage: LoreGenerationUsage }> {
  const selectedSet = new Set(selectedIds);
  const selected = plan.seeds.filter(seed => selectedSet.has(seed.id));
  if (!selected.length || selectedIds.length !== selected.length || selectedSet.size !== selected.length) {
    throw new Error('请选择本轮有效的词条。');
  }
  const currentContext = buildCollectionExpansionContext(novel, plan.collectionId, plan.brief);
  if (!canUseGenerationContext(plan.sourceContext, currentContext)) {
    throw new Error('参考的作品资料已发生变化，请重新生成扩展草稿。');
  }
  if (!plan.seeds.every(isWorldSeed)) throw new Error('请先填写所有词条的名称和扩展方向。');
  const collections = getNovelLoreCollections(novel.loreCollections, novel.hiddenLoreCollectionIds);
  const scoped = ensureNovelLoreEntries(novel).filter(entry => resolveLoreCollectionId(entry, collections) === plan.collectionId);
  const fixed = scoped.filter(entry => !selectedSet.has(entry.id));
  assertNoNameCollisions(selected, [...fixed, ...plan.seeds.filter(seed => !selectedSet.has(seed.id))]);
  const context = JSON.parse(currentContext);
  readGroups(plan.groups ?? [], new Set([...plan.seeds, ...fixed].map(entry => entry.name)));
  const entriesFrom = (dossiers: NovelLoreEntry[]) => {
    const duplicate = dossiers.find(entry => repeatsWorldOverview(entry, novel));
    if (duplicate) throw new Error(`「${duplicate.name}」全文重复了世界背景或写作约束，请补充具体的运作条件后重试。`);
    const byName = new Map(dossiers.map(entry => [entry.name, entry]));
    const entries = selected.filter(seed => byName.has(seed.name.trim())).map(seed => {
      const dossier = byName.get(seed.name.trim())!;
      if (!dossier.aiSummary) throw new Error('模型漏写了「' + seed.name + '」的摘要。');
      const entry = { ...dossier, id: seed.id, collectionId: plan.collectionId,
        aliases: [...new Set([...seed.aliases, ...dossier.aliases])] };
      entry.aiSummary = { text: dossier.aiSummary.text, sourceHash: buildLoreSummarySourceHash(entry) };
      return entry;
    });
    assertNoNameCollisions(entries, [...fixed, ...plan.seeds.filter(seed => !selectedSet.has(seed.id)), ...reviewedEntries]);
    return entries;
  };
  try {
    const result = await deepenLoreSeeds({
      seeds: selected, existing: fixed, apiSettings, maxTokens, signal, purpose: 'expand-collection',
      request: [plan.brief, ...(plan.followUps ?? [])].join('\n'), onProgress,
      systemPrompt: '照作者确认的名单和每条扩展方向深化，只写目标分类的角度。每条种子的 revisionDirection 是作者对此词条的明确修订要求，优先于旧档案、总纲及默认模板；多次修订冲突时以最后一条为准，只应用于对应词条。作者要求删除的剧情不得从其他参考资料重新补回。地点档案用“隶属于某地”或“位于某地”明确上下级，用已有地名描述交通与相邻关系。教育、医疗等设施写清所在区域。保留既有群体的规模、成员和区分。',
      userContext: { ...context, reviewedSeeds: plan.seeds, groups: plan.groups,
        reviewedDossiers: reviewedEntries.map(({ name, aliases, content, aiSummary }) => ({ name, aliases,
          headings: content.split('\n').filter(line => /^###\s/.test(line)), summary: aiSummary?.text })) },
    });
    return { entries: entriesFrom(result.entries), usage: result.usage };
  } catch (error) {
    if (error instanceof LoreDeepeningPartialError) {
      throw new CollectionExpansionPartialError(error.message, entriesFrom(error.completedEntries), error.completedUsage);
    }
    throw error;
  }
}
