import { tryParseAiJson } from '@/utils/ai-json';
import { requestCompletionWithUsage, type ChatCompletionResult } from '@/services/llm';
import { cloneNovelOutline } from '@/utils/novel-outline-proposals';
import { buildNovelCharacterContext } from '@/utils/novel-narrative-context';
import { getVolumeSynopsis } from '@/utils/novel-outline-structure';
import type { ApiSettings, Novel, NovelOutline, NovelVolumePlan, OpenAIChatMessage } from '@/types/tavern';

type OutlineAssistantCompletion = (input: Parameters<typeof requestCompletionWithUsage>[0]) => Promise<ChatCompletionResult>;

export type OutlineTextRevisionResult = {
  outline: NovelOutline;
  tokens?: number;
};

export type OutlineTextRevisionRequest = {
  novel: Novel;
  outline: NovelOutline;
  volume: NovelVolumePlan;
  instruction: string;
  apiSettings: ApiSettings;
  /** Test seam; production callers use the configured LLM client. */
  requestCompletion?: OutlineAssistantCompletion;
};

function extractJsonObject(text: string): unknown {
  return tryParseAiJson(text) ?? null;
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function novelContext(novel: Novel, instruction: string): string {
  return buildNovelCharacterContext(novel, instruction).slice(0, 12000);
}

function preserveTokens(result: ChatCompletionResult): number | undefined {
  const total = (result.promptTokens ?? 0) + (result.completionTokens ?? 0);
  return total > 0 ? total : undefined;
}

/**
 * Produce a reviewable outline candidate without mutating the store or widening
 * the requested edit scope. A volume edit can change only its prose metadata.
 */
export async function requestOutlineTextRevision({
  novel,
  outline,
  volume,
  instruction,
  apiSettings,
  requestCompletion = requestCompletionWithUsage,
}: OutlineTextRevisionRequest): Promise<OutlineTextRevisionResult> {
  const authorInstruction = instruction.trim();
  if (!authorInstruction) throw new Error('请先写下希望 AI 修改的方向。');
  if (!outline.volumes.some((item) => item.id === volume.id)) {
    throw new Error('当前卷已不在这份大纲中，请刷新后重试。');
  }

  const scope = `当前范围：第 ${outline.volumes.findIndex((item) => item.id === volume.id) + 1} 卷《${volume.title}》`;
  const schema = '{"volume":{"title":"卷名","summary":"合并后的本卷梗概与约束"}}';
  const messages: OpenAIChatMessage[] = [
    {
      role: 'system',
      content: [
        '你是中文小说策划编辑。只输出 JSON，不要 Markdown、解释或额外字段。',
        '只修改当前卷的 title、summary；必须保留章节数组、章节编号、计划章数、每章字数和其他结构。卷级基调、伏笔边界、前后卷交接等旧约束已合入当前梗概，不能另写独立字段。',
        `输出格式：${schema}`,
        `【当前小说上下文】\n${novelContext(novel, authorInstruction)}`,
        `【只读·全书主线摘要】\n${outline.summary}`,
      ].join('\n\n'),
    },
    {
      role: 'user',
      content: [
        scope,
        `作者修改要求：${authorInstruction}`,
        `当前卷梗概与约束：${getVolumeSynopsis(volume) || '（未填写）'}\n\n当前大纲 JSON：${JSON.stringify(volume)}`,
      ].join('\n\n'),
    },
  ];
  const result = await requestCompletion({ responseFormat: 'json',
    apiSettings: { ...apiSettings, streamingEnabled: false, thinkingDisabled: true },
    messages,
    purpose: 'outline-text-revision-candidate',
    maxTokens: 1800,
    temperature: 0.35,
  });
  if (!result.content.trim()) throw new Error('模型没有返回卷纲修改内容，原大纲已保留。');
  const payload = extractJsonObject(result.content);
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new Error('模型返回的卷纲不是有效 JSON，原大纲已保留。');

  const next = cloneNovelOutline(outline);
  const record = payload as Record<string, unknown>;
  const rawVolume = record.volume && typeof record.volume === 'object' && !Array.isArray(record.volume)
    ? record.volume as Record<string, unknown>
    : record;
  const target = next.volumes.find((item) => item.id === volume.id);
  if (!target) throw new Error('当前卷已不在这份大纲中，请刷新后重试。');
  const title = text(rawVolume.title);
  const summary = text(rawVolume.summary);
  if (!title || !summary) throw new Error('模型返回的卷名或卷纲为空，原大纲已保留。');
  target.title = title;
  target.summary = summary;
  delete target.tone;
  delete target.foreshadowing;
  delete target.handoff;
  delete target.plannedChapterCount;
  delete target.wordsPerChapter;
  return { outline: next, tokens: preserveTokens(result) };
}
