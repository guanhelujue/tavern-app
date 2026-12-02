import { MAX_NOVEL_LOCATION_EXTRACTION_TOTAL, MAX_NOVEL_LORE_SUMMARY_LENGTH } from '@/constants/novel-lore';
import { requestCreateCompletion, extractJsonObject, resolveNovelCreateMaxTokens, NOVEL_CREATE_USAGE_TASKS, type CreateAiUsage } from './shared';
import type { ApiSettings, NovelLoreEntry } from '@/types/tavern';
import type { LoreCharacterSource } from '@/services/novel-lore-character-context';
import { buildLoreCharacterContext } from '@/services/novel-lore-character-context';
import { buildLoreSummarySourceHash, loreEntriesToWorldbookEntries, normalizeLoreEntry } from '@/utils/novel-lore';
import { scanWorldbookEntriesRecursively } from '@/utils/worldbook';
import { asString, generateId, normalizeAliases } from '@/utils/helpers';

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readLoreConflicts(raw: string): string[] {
  const payload = extractJsonObject(raw);
  if (!isPlainObject(payload)) throw new Error('AI 返回的设定必须是 JSON 对象。');
  if (payload.conflicts === undefined) return [];
  if (!Array.isArray(payload.conflicts) || payload.conflicts.some((value) => typeof value !== 'string')) {
    throw new Error('设定冲突信息格式无效。');
  }
  return payload.conflicts.map((value: string) => value.trim()).filter(Boolean);
}

const LORE_CHARACTER_CONSTRAINTS = `已有世界资料与【相关已建档人物事实】都是只读约束。区分人物基础档案与当前身份，不把当前变化倒写成历史；不修改人物、不凭空补造师承、职务或管辖关系。若用户要求、当前草稿或给定事实相互冲突且无法同时满足，只输出 {"conflicts":["具体冲突及涉及的已有事实"]}，交由作者确认，不自行选择覆盖哪一方。已有具名人物可作为事实依据，但不得新增人物卡。`;

function matchingLoreKeys(query: string, entries: NovelLoreEntry[]) {
  const text = query.toLowerCase();
  return entries.filter((entry) => entry.enabled !== false && !entry.stale
    && loreNameKeys(entry).some((key) => text.includes(key))).flatMap(loreNameKeys);
}

function loreNameKeys(entry: Pick<NovelLoreEntry, 'name' | 'aliases'>) {
  return [entry.name, ...entry.aliases]
    .map((value) => value.trim().toLowerCase())
    .filter(Boolean);
}

/** Share the writing lookup's active-entry, alias and reference semantics. */
function buildRelatedLoreContext(query: string, entries: NovelLoreEntry[]) {
  return scanWorldbookEntriesRecursively(loreEntriesToWorldbookEntries(entries), query, 2400)
    .map((entry) => entry.content)
    .join('\n\n');
}

function parseLocationEntries(raw: string, existingEntries: NovelLoreEntry[], background: string) {
  const parsed = extractJsonObject(raw) as { entries?: unknown };
  if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.entries)) {
    throw new Error('AI 返回格式无效，缺少 entries 数组。');
  }
  if (parsed.entries.length > MAX_NOVEL_LOCATION_EXTRACTION_TOTAL) {
    throw new Error(`AI 返回超过 ${MAX_NOVEL_LOCATION_EXTRACTION_TOTAL} 条地点。`);
  }
  const source = background.toLowerCase();
  const reserved = new Set(existingEntries.flatMap(loreNameKeys));
  const seen = new Set<string>();
  const entries: NovelLoreEntry[] = [];
  for (const row of parsed.entries) {
    if (!row || typeof row !== 'object') throw new Error('AI 返回了无效的地点条目。');
    const value = row as Record<string, unknown>;
    const name = asString(value.name).trim();
    const content = asString(value.content).trim();
    const aiSummary = asString(value.aiSummary).trim() || content;
    if (aiSummary.length > MAX_NOVEL_LORE_SUMMARY_LENGTH) {
      throw new Error(`地点「${name || '未命名'}」的 AI 摘要超过 ${MAX_NOVEL_LORE_SUMMARY_LENGTH} 字。`);
    }
    if (value.type !== 'location' || !name || !content) {
      throw new Error('提取结果必须是包含名称和正文的 location 地点条目。');
    }
    const aliases = normalizeAliases(value.aliases);
    const keys = [name, ...aliases].map((item) => item.toLowerCase());
    if (keys.some((key) => !source.includes(key))) {
      throw new Error(`地点「${name}」的名称或别名未在世界背景中明确出现。`);
    }
    if (keys.some((key) => reserved.has(key) || seen.has(key))) continue;
    keys.forEach((key) => seen.add(key));
    const entry = normalizeLoreEntry({
      id: generateId('lore'), type: 'location', name, aliases, content, enabled: true,
      aiSummary: { text: aiSummary, sourceHash: '' },
      updatedAt: new Date().toISOString(),
    });
    entry.aiSummary = { text: aiSummary, sourceHash: buildLoreSummarySourceHash(entry) };
    entries.push(entry);
  }
  return entries;
}

export async function extractNovelLocationsFromBackground({
  apiSettings,
  novelCreateMaxTokens,
  novelName,
  intro,
  worldName,
  worldEra,
  worldRules,
  existingEntries = [],
  characterSource,
  background,
  signal,
  onUsage,
}: {
  apiSettings: ApiSettings;
  novelCreateMaxTokens?: number;
  novelName: string;
  intro?: string;
  worldName?: string;
  worldEra?: string;
  worldRules?: string;
  existingEntries?: NovelLoreEntry[];
  characterSource?: LoreCharacterSource;
  background: string;
  signal?: AbortSignal;
  onUsage?: (usage: CreateAiUsage) => void;
}): Promise<NovelLoreEntry[]> {
  const source = background.trim();
  if (!source) throw new Error('请先填写需要提取地点的世界背景。');
  const related = buildRelatedLoreContext(source, existingEntries);
  const characterFacts = buildLoreCharacterContext({
    source: characterSource, query: source, focusKeys: matchingLoreKeys(source, existingEntries),
  });
  const userContent = [
    `【小说名称】${novelName.trim() || '未命名'}`,
    intro?.trim() ? `【作品介绍·辅助背景】${intro.trim()}` : '',
    worldName?.trim() ? `【世界名称】${worldName.trim()}` : '',
    worldEra?.trim() && worldEra.trim() !== source ? `【已保存世界背景·辅助参考】${worldEra.trim()}` : '',
    worldRules?.trim() ? `【补充设定】${worldRules.trim()}` : '',
    `【待提取地点的世界背景·唯一地点来源】\n${source}`,
    `【已有名称与别名（禁止重复）】${existingEntries.flatMap(loreNameKeys).join('、') || '暂无'}`,
    related ? `【相关已有设定·仅供核对】\n${related}` : '',
    characterFacts,
  ].filter(Boolean).join('\n\n');
  const systemPrompt = `你是小说地点整理助手。从作者提供的世界背景中提取明确出现的地点，供作者审阅。
只输出 JSON：{"entries":[{"type":"location","name":"背景中的地点名称","aliases":[],"content":"完整地点档案","aiSummary":"供正文检索的短事实摘要"}]}。
要求：
1. 只提取地点、区域、城池、山川、建筑等地理实体；不要生成势力、人物、物品或抽象规则条目。
2. 名称和别名必须在【待提取地点的世界背景】中原样出现；不要从辅助参考中新增地点，不得原创或为凑数补造地点。
3. content 只整理背景明确支持的事实；相关已有设定用于核对，不能借此虚构新的地理关系或地点。
4. 地理包含、势力管辖、组织隶属是不同关系；仅在背景明确说明时记录，不为每座山、城、河创建派系。
5. 已有名称和别名不得重复。aliases 保留背景中明确出现的所有别称；content 保留背景支持的完整档案，不截断、不为填满篇幅补写；aiSummary 只概括其中短事实。
6. 最多 ${MAX_NOVEL_LOCATION_EXTRACTION_TOTAL} 条，没有可新增地点时返回 {"entries":[]}，不要求固定数量。
7. ${LORE_CHARACTER_CONSTRAINTS}人物资料仅供一致性核对，不能从中新增背景未出现的地点。`;
  const { raw, usage } = await requestCreateCompletion({
    apiSettings,
    maxTokens: resolveNovelCreateMaxTokens(novelCreateMaxTokens, 4000),
    signal,
    temperature: Math.min(Math.max(apiSettings.temperature, 0.2), 0.4),
    purpose: NOVEL_CREATE_USAGE_TASKS.lore,
    systemPrompt,
    userContent,
    validate: (text) => {
      if (!readLoreConflicts(text).length) parseLocationEntries(text, existingEntries, source);
      return true;
    },
  });
  onUsage?.(usage);
  const conflicts = readLoreConflicts(raw);
  if (conflicts.length) throw new Error(`已有设定存在冲突，请先确认：\n${conflicts.join('\n')}`);
  return parseLocationEntries(raw, existingEntries, source);
}

