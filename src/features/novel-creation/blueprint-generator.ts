import { requestCompletionWithUsage } from '../../services/llm';
import type { ContentBanFlags } from '@/constants/content-bans';
import { buildContentBanPrompt } from '@/utils/writing-prompt-extensions';
import type { ApiSettings } from '../../types/tavern';
import { asRecord } from '../../utils/helpers';
import { createEmptyBlueprint, type StoryBlueprint } from './domain';

export function normalizeBlueprintProposals(value: unknown): StoryBlueprint[] {
  const rows = asRecord(value).mainlines;
  if (!Array.isArray(rows) || rows.length < 1 || rows.length > 3
    || rows.some((item) => typeof item !== 'string' || !item.trim())) return [];
  return rows.map((premise) => ({ ...createEmptyBlueprint(), premise: premise.trim() }));
}

/** Keep every part of an unparsed reply, preferring visible option boundaries. */
export function splitRawMainlines(content: string): string[] {
  const text = content.trim();
  if (!text) return [];
  const headings = [...text.matchAll(/(?:^|\n)[ \t]*(?:#{1,6}[ \t]*)?(?:(?:主线|方案|方向)[ \t]*[一二三123]|[123][.、．])[：:、. \t]*/g)]
    .map((match) => match.index);
  const jsonBoundaries = [...text.matchAll(/",\s*(?=")|},\s*(?={)/g)]
    .map((match) => match.index + match[0].length);
  const boundaries = headings.length >= 3 ? headings.slice(1, 3) : jsonBoundaries;
  if (boundaries.length >= 2) {
    const [first, second] = boundaries;
    return [text.slice(0, first), text.slice(first, second), text.slice(second)];
  }
  // Unrecognizable formatting is still readable; rough thirds preserve the original text.
  const chars = Array.from(text);
  const size = Math.ceil(chars.length / 3);
  return [0, size, size * 2].map((start) => chars.slice(start, start + size).join('')).filter(Boolean);
}

export function buildBlueprintSystemPrompt() {
  return `你帮助作者整理小说的主线大纲。主线就是全书的主体大纲，是后续分卷规划的起点；把作者已有的故事方向整理清楚即可，信息已经足够时允许保持简短。

作者已经确定故事方向、核心目标或主要发展脉络时，只返回 1 份忠实于原意的总纲，不凑三个方案，也不提供同义改写。
只有作者尚未确定方向、仅给出零散意象或题材、或完全留空时，才返回 3 份核心行动与发展路径有实质区别的候选大纲。

严格围绕作者已给出的事实、目标、题材和限制，保留人物数量与关系、核心事件、反派姓名、事件发生阶段及结局基调。必要时补足表达和已有信息之间的逻辑衔接；无法从原文确定的因果或细节保持开放，不用自行编造的设定填满。
已有明确方向时，不强制新增贯穿目标、任务、阻碍、转折或结局，不规定扩写字数，不为了显得丰富而增加情节。作者尚未确定方向时可以提出候选故事，但仍需简洁，遵守作者已经给出的限制。
作者给出了分卷安排时，在总纲中保留原有卷数与事件顺序，不按卷逐段扩写，也不生成详细卷纲或章纲；不能把后期危机提前到初识阶段，也不能将群像改成单一主角。
只整理主体故事，不额外生成书名、人设表、世界百科、修炼等级表、支线或章节目录，也不预设全书字数。没有指定姓名时使用角色称谓即可。

只输出 JSON，mainlines 的每一项是一份完整的主线大纲；分段换行须在 JSON 字符串内正确转义。已明确方向时使用单项数组：
{"mainlines":["根据作者已有内容整理的简明主线大纲"]}
尚未确定方向时，才在同一个 mainlines 数组中放入 3 份不同的大纲。`;
}

export async function generateBlueprintProposals({ apiSettings, seed, maxTokens, contentBans, signal }: {
  apiSettings: ApiSettings;
  seed: string;
  maxTokens: number;
  contentBans?: Partial<ContentBanFlags>;
  signal?: AbortSignal;
}): Promise<StoryBlueprint[]> {
  const response = await requestCompletionWithUsage({
    apiSettings: { ...apiSettings, streamingEnabled: false },
    purpose: 'create-blueprint',
    maxTokens,
    signal,
    messages: [
      { role: 'system', content: [buildBlueprintSystemPrompt(), buildContentBanPrompt(contentBans)].filter(Boolean).join('\n\n') },
      { role: 'user', content: seed.trim() ? `作者的想法：${seed.trim()}` : '我还没有具体想法，请给出三个不同方向的主线大纲。' },
    ],
  });
  if (!response.content.trim()) throw new Error('模型没有返回主线内容，请重试。');
  try {
    const proposals = normalizeBlueprintProposals(JSON.parse(response.content));
    if (proposals.length) return proposals;
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
  }
  return splitRawMainlines(response.content).map((premise) => ({
    ...createEmptyBlueprint(), premise, unparsed: true,
  }));
}
