import { MAX_NOVEL_LORE_SUMMARY_LENGTH, NOVEL_LORE_TYPE_LABELS, isNovelLoreTypeId } from '@/constants/novel-lore';
import { requestCompletionWithUsage } from '@/services/llm';
import { buildLoreCharacterContext } from '@/services/novel-lore-character-context';
import type { ApiSettings, Novel, NovelLoreEntry } from '@/types/tavern';
import { extractAiJsonObject } from '@/utils/ai-json';
import { buildLoreSummarySourceHash, createEmptyLoreEntry, getNovelLoreCollections, resolveLoreCollectionId } from '@/utils/novel-lore';

export type LoreGenerationSource = Pick<Novel, 'name' | 'worldName' | 'worldEra' | 'gameRules' | 'outline' | 'cast' | 'novelStoryAnalysis' | 'loreEntries' | 'loreCollections' | 'hiddenLoreCollectionIds'>;
export type LoreGenerationUsage = { promptTokens: number; completionTokens: number; modelId?: string };

export const WORLD_MECHANICS_INSTRUCTIONS = 'world 只收录具名且可独立查询的全局机制、制度、能力或技术。说明其运作条件、边界、代价或例外。单纯复述背景或作者写作约束的“世界概况”“时代背景”“规则总览”无需建档。';

export function repeatsWorldOverview(entry: Pick<NovelLoreEntry, 'type' | 'content'>, world: Pick<Novel, 'worldEra' | 'gameRules'>) {
  return entry.type === 'world' && [world.worldEra, world.gameRules].some(text => text.trim() === entry.content.trim());
}

export const LORE_DOSSIER_INSTRUCTIONS = `你负责为作者深化世界设定档案。完整档案用于阅读、修改和后续创作，AI 摘要用于正文中的按需检索。
依据当前作品资料和作者要求确定题材、故事规模与叙事形式，不预设人物数量、主角结构或特定题材的世界规则。
完整档案必须在已有事实基础上增加有因果联系的细节，不能仅复述世界总述、堆形容词或填空模板。按条目类型选择适用的内容组织自然的小标题，不必逐项填满：
- 组织或势力：目标与成员构成、资源来源、加入条件、日常运转、内部分歧、与其他组织的具体关系。
- 地点：空间位置与交通、地貌与生活、资源及控制权、当地秩序、可进入与不可进入之处。
- 运行机制：${WORLD_MECHANICS_INSTRUCTIONS}
- 物品：来历与外观、用途、使用条件与限制；特殊性质仅在背景支持时补充，不擅自指定持有人。
- 历史或传闻：发生背景、利益与因果、留下的现实影响，区分已知事实与世界内流传的说法。
根据条目的实际复杂度写足有用细节；复杂设定可以充分展开，简单事实可以简短，不为凑字数扩写。
档案小标题统一使用 Markdown 三级标题（### 标题），不混用【标题】。同类型档案沿用上文已生成的标题结构，按实际信息选用上述栏目，不编造内容填空。
静态地点与势力档案默认只写当前背景、规则、成员和关系，不把后续分卷的交锋、胜负、剧情用途或结局写入档案；作者明确要求记录的既往事件除外。作者本次修订或负向约束优先于参考资料，不能从总纲补回作者要求删除的内容。
保留作者已明确的名称、数量、顺序、人物关系与归属。没有明确的人物身份或归属不得自行分配，不从人物数量推导组织数量或一一对应关系。档案正文只写世界内部的事实，不把作者视角的叙事作用写成世界设定，不推进尚未发生的情节。
AI 摘要仅从这份完整档案提炼身份、关键规则、关系、限制和易写错的区别，不添加新事实，不以赞美或套话代替具体信息。摘要建议200至500字，最多${MAX_NOVEL_LORE_SUMMARY_LENGTH}字。`;

export function isLoreDossierPayload(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false;
  const item = value as Record<string, unknown>;
  return isNovelLoreTypeId(item.type) && typeof item.name === 'string' && Boolean(item.name.trim())
    && Array.isArray(item.aliases) && item.aliases.every((alias) => typeof alias === 'string')
    && typeof item.content === 'string' && Boolean(item.content.trim())
    && typeof item.aiSummary === 'string' && Boolean(item.aiSummary.trim())
    && item.aiSummary.trim().length <= MAX_NOVEL_LORE_SUMMARY_LENGTH;
}

export function parseLoreDossier(value: unknown, base?: NovelLoreEntry): NovelLoreEntry {
  if (!isLoreDossierPayload(value)) throw new Error('模型返回的档案或 AI 摘要不完整，请重试。');
  const payload = value as { type: NovelLoreEntry['type']; name: string; aliases: string[]; content: string; aiSummary: string };
  const entry = {
    ...(base ?? createEmptyLoreEntry(payload.type)),
    type: payload.type,
    name: payload.name.trim(),
    aliases: [...new Set(payload.aliases.map((alias) => alias.trim()).filter(Boolean))],
    content: payload.content.trim(),
    updatedAt: new Date().toISOString(),
  };
  return { ...entry, aiSummary: { text: payload.aiSummary.trim(), sourceHash: buildLoreSummarySourceHash(entry) } };
}

export async function generateLoreDossier({ novel, current, brief, apiSettings, maxTokens, signal }: {
  novel: LoreGenerationSource; current: NovelLoreEntry; brief: string;
  apiSettings: ApiSettings; maxTokens: number; signal?: AbortSignal;
}) {
  if (!current.name.trim() && !brief.trim()) throw new Error('请填写名称或构建要求。');
  const collections = getNovelLoreCollections(novel.loreCollections, novel.hiddenLoreCollectionIds);
  const collectionId = resolveLoreCollectionId(current, collections);
  const collection = collections.find((item) => item.id === collectionId);
  if (!collection) throw new Error('请先新建或恢复一个分类，再生成档案。');
  const result = await requestCompletionWithUsage({
    apiSettings: { ...apiSettings, streamingEnabled: false, continuationOnTruncation: false },
    purpose: 'create-lore-dossier', maxTokens, signal, responseFormat: 'json', allowPartialJson: false,
    validateJson: (value) => isLoreDossierPayload(value)
      && (value as NovelLoreEntry).type === current.type
      && (!current.name.trim() || (value as NovelLoreEntry).name.trim() === current.name.trim()),
    messages: [
      { role: 'system', content: `${LORE_DOSSIER_INSTRUCTIONS}\n只输出 JSON：{"type":"指定类型","name":"名称","aliases":["别名"],"content":"完整档案","aiSummary":"从档案提炼的摘要"}。当前有名称时不得改名，类型不可更改。` },
      { role: 'user', content: JSON.stringify({
        request: brief.trim() || '保留已确定的事实，深化这份档案。',
        type: current.type, typeLabel: NOVEL_LORE_TYPE_LABELS[current.type],
        collection: { name: collection.name, description: collection.description },
        current: { name: current.name, aliases: current.aliases, content: current.content },
        world: { name: novel.worldName, background: novel.worldEra, rules: novel.gameRules },
        mainOutline: novel.outline?.summary ?? '',
        relatedCharacters: buildLoreCharacterContext({ source: novel, query: [brief, current.name, current.content].join('\n') }),
        otherSettings: novel.loreEntries.filter((entry) => entry.id !== current.id && !entry.stale)
          .map(({ name, type, aliases, content }) => ({ name, type, aliases, content })),
      }) },
    ],
  });
  const entry = parseLoreDossier(extractAiJsonObject(result.content), current);
  if (repeatsWorldOverview(entry, novel)) throw new Error('生成的机制全文重复了世界背景或写作约束，请补充具体的运作条件后重试。');
  if (entry.type !== current.type || (current.name.trim() && entry.name !== current.name.trim())) throw new Error('生成结果改变了条目名称或类型，请重试。');
  return { entry, usage: usageOf(result) };
}

export async function generateLoreSummary({ entry, apiSettings, signal }: {
  entry: NovelLoreEntry; apiSettings: ApiSettings; signal?: AbortSignal;
}) {
  if (!entry.name.trim() || !entry.content.trim()) throw new Error('请先填写名称和完整档案。');
  const valid = (value: unknown): value is { summary: string } => {
    const text = (value as { summary?: unknown } | null)?.summary;
    return typeof text === 'string' && Boolean(text.trim()) && text.trim().length <= MAX_NOVEL_LORE_SUMMARY_LENGTH;
  };
  const result = await requestCompletionWithUsage({
    apiSettings: { ...apiSettings, streamingEnabled: false, continuationOnTruncation: false },
    purpose: 'create-lore-summary', maxTokens: 1800, signal, responseFormat: 'json', allowPartialJson: false,
    validateJson: valid,
    messages: [
      { role: 'system', content: `从作者提供的档案提炼供正文写作使用的事实摘要。只使用档案中已有的信息，保留名称、地位、重要关系、能力边界、代价和例外；不得添加设定、改写数量或将传闻当成事实。删除重复措辞与空泛评价，建议200至500字，最多${MAX_NOVEL_LORE_SUMMARY_LENGTH}字。只输出JSON：{"summary":"摘要"}。` },
      { role: 'user', content: JSON.stringify({ type: entry.type, name: entry.name, aliases: entry.aliases, content: entry.content }) },
    ],
  });
  const parsed = extractAiJsonObject(result.content);
  if (!valid(parsed)) throw new Error('模型没有返回有效摘要，请重试。');
  return { aiSummary: { text: parsed.summary.trim(), sourceHash: buildLoreSummarySourceHash(entry) }, usage: usageOf(result) };
}

export function usageOf(result: { promptTokens?: number; completionTokens?: number; model?: string }): LoreGenerationUsage {
  return { promptTokens: result.promptTokens ?? 0, completionTokens: result.completionTokens ?? 0, modelId: result.model };
}
