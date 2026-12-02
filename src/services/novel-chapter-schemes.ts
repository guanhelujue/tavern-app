import { tryParseAiJson } from '@/utils/ai-json';
import { isTruncationFinishReason, requestCompletionWithUsage, type ChatCompletionResult } from '@/services/llm';
import { buildNovelCharacterContext } from '@/utils/novel-narrative-context';
import { getChapterPlans, getVolumeSynopsis } from '@/utils/novel-outline-structure';
import { buildContentBanPrompt } from '@/utils/writing-prompt-extensions';
import type { ContentBanFlags } from '@/constants/content-bans';
import type { ApiSettings, Novel, NovelOutline, NovelVolumePlan, OpenAIChatMessage } from '@/types/tavern';

export type ChapterSchemeChapter = {
  title: string;
  goal: string;
  endingHook?: string;
  sceneEnd?: boolean;
  characterChange?: string;
  foreshadowing?: string;
};

export type ChapterScheme = {
  title: string;
  summary: string;
  additions: string;
  chapters: ChapterSchemeChapter[];
};

type Completion = (input: Parameters<typeof requestCompletionWithUsage>[0]) => Promise<ChatCompletionResult>;

function stringValue(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function objectValue(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function parsePayload(content: string): Record<string, unknown> {
  const parsed = tryParseAiJson(content);
  const record = objectValue(parsed);
  if (!record) throw new Error('模型返回的章节方案不是有效 JSON。');
  return record;
}

function parseScheme(value: unknown): ChapterScheme {
  const record = objectValue(value);
  if (!record) throw new Error('模型返回的章节方案结构不完整。');
  const title = stringValue(record.title);
  const summary = stringValue(record.summary);
  const additions = stringValue(record.additions);
  if (!title || !summary || !additions || !Array.isArray(record.chapters) || !record.chapters.length) {
    throw new Error('模型返回的章节方案缺少标题、梗概、补充内容或章节列表。');
  }
  const chapters = record.chapters.map((item) => {
    const chapter = objectValue(item);
    if (!chapter) throw new Error('模型返回的章节条目结构不完整。');
    const parsed: ChapterSchemeChapter = {
      title: stringValue(chapter.title),
      goal: stringValue(chapter.goal),
    };
    if (!parsed.title || !parsed.goal) throw new Error('模型返回的章节标题或目标为空。');
    for (const key of ['endingHook', 'characterChange', 'foreshadowing'] as const) {
      const value = stringValue(chapter[key]);
      if (value) parsed[key] = value;
    }
    if (chapter.sceneEnd !== undefined && typeof chapter.sceneEnd !== 'boolean') {
      throw new Error('模型返回的场景收束标记无效。');
    }
    if (typeof chapter.sceneEnd === 'boolean') parsed.sceneEnd = chapter.sceneEnd;
    return parsed;
  });
  const signature = chapters.map((chapter) => `${chapter.title}\u0000${chapter.goal}`).join('\u0001');
  if (!signature) throw new Error('模型返回的章节方案为空。');
  return { title, summary, additions, chapters };
}

function currentChapterContext(chapters: NovelVolumePlan['chapters'], targetChapterIndexes?: number[]) {
  const selected = targetChapterIndexes?.length ? new Set(targetChapterIndexes) : undefined;
  return chapters.map((chapter) => {
    const scope = selected ? (selected.has(chapter.index) ? '【可重拟】' : '【只读】') : '【已知章纲】';
    return `${scope} 第${chapter.index}章《${chapter.title}》：${chapter.goal}${chapter.characterChange ? `；人物变化：${chapter.characterChange}` : ''}${chapter.endingHook ? `；章末衔接：${chapter.endingHook}` : ''}`;
  }).join('\n') || '（尚无既有章纲）';
}

function proseContext(novel: Novel, targetChapterIndexes?: number[], insertAfterIndex?: number) {
  const finals = (novel.chapters ?? []).filter((chapter) => chapter.status === 'final').sort((a, b) => a.index - b.index);
  const anchors = targetChapterIndexes?.length ? targetChapterIndexes : insertAfterIndex === undefined ? [] : [insertAfterIndex];
  const selected = targetChapterIndexes?.length ? new Set(targetChapterIndexes) : undefined;
  const first = Math.min(...anchors) - 2;
  const last = Math.max(...anchors) + 2;
  const relevant = anchors.length
    ? finals.filter((chapter) => chapter.index >= first && chapter.index <= last)
    : finals.slice(-5);
  return relevant
    .map((chapter) => {
      const body = !chapter.contentStatus || chapter.contentStatus === 'loaded'
        ? chapter.content.slice(0, 700)
        : '（正文尚未加载）';
      return `${selected?.has(chapter.index) ? '【目标范围】' : '【连续性参考】'} 第${chapter.index}章《${chapter.title}》：${chapter.summary || body}`;
    }).join('\n') || '（尚无可用的已定稿正文摘要）';
}

function scopeAndValidation(outline: NovelOutline, volumeId?: string, targetChapterIndexes?: number[]) {
  const volume = volumeId ? outline.volumes.find((item) => item.id === volumeId) : undefined;
  if (volumeId && !volume) throw new Error('当前卷已不在这份大纲中，请刷新后重试。');
  if (targetChapterIndexes?.length) {
    const chapters = volume ? volume.chapters : (outline.chapters ?? []);
    const available = new Set(chapters.map((chapter) => chapter.index));
    const unique = new Set(targetChapterIndexes);
    if (unique.size !== targetChapterIndexes.length || targetChapterIndexes.some((index) => !Number.isInteger(index) || !available.has(index))) {
      throw new Error('局部重拟范围包含不存在或重复的章节，原章纲已保留。');
    }
    const sorted = [...chapters].sort((a, b) => a.index - b.index);
    const positions = targetChapterIndexes.map((index) => sorted.findIndex((chapter) => chapter.index === index)).sort((a, b) => a - b);
    if (positions.some((position, order) => order > 0 && position !== positions[order - 1] + 1)) {
      throw new Error('局部重拟只能选择连续章节。');
    }
  }
  return volume;
}

/** Generate three reviewable, content-led chapter schemes without mutating an outline. */
export async function generateNovelChapterSchemes({
  novel,
  outline,
  volumeId,
  apiSettings,
  contentBans,
  approximateChapterCount,
  wordsPerChapter,
  instruction,
  targetChapterIndexes,
  signal,
  insertAfterIndex,
  requestCompletion = requestCompletionWithUsage,
}: {
  novel: Novel;
  outline: NovelOutline;
  volumeId?: string;
  apiSettings: ApiSettings;
  contentBans?: Partial<ContentBanFlags>;
  approximateChapterCount?: number;
  wordsPerChapter?: number;
  instruction?: string;
  targetChapterIndexes?: number[];
  signal?: AbortSignal;
  insertAfterIndex?: number;
  requestCompletion?: Completion;
}): Promise<{ schemes: ChapterScheme[]; tokens: number }> {
  const volume = scopeAndValidation(outline, volumeId, targetChapterIndexes);
  const scopedChapters = getChapterPlans(outline, volumeId);
  if (insertAfterIndex !== undefined) {
    if (!Number.isInteger(insertAfterIndex) || !scopedChapters.some((chapter) => chapter.index === insertAfterIndex)) {
      throw new Error('插入位置不存在，原章纲已保留。');
    }
    if (targetChapterIndexes?.length) throw new Error('局部重拟与新增插入不能同时使用。');
  }
  const authorInstruction = stringValue(instruction);
  if (approximateChapterCount !== undefined && (!Number.isInteger(approximateChapterCount) || approximateChapterCount < 1)) {
    throw new Error('预计章数必须是大于 0 的整数。');
  }
  if (wordsPerChapter !== undefined && (!Number.isInteger(wordsPerChapter) || wordsPerChapter < 1)) {
    throw new Error('每章字数必须是大于 0 的整数。');
  }
  const chapterCount = approximateChapterCount;
  const wordBudget = wordsPerChapter;
  const scope = volume ? `第${outline.volumes.indexOf(volume) + 1}卷《${volume.title || '未命名'}》` : '未分卷章节';
  const anchors = targetChapterIndexes?.length ? targetChapterIndexes : insertAfterIndex === undefined ? [] : [insertAfterIndex];
  const firstAnchor = Math.min(...anchors);
  const lastAnchor = Math.max(...anchors);
  const boundaries = anchors.length
    ? scopedChapters.slice(Math.max(0, scopedChapters.findIndex((chapter) => chapter.index === firstAnchor) - 2),
      scopedChapters.findIndex((chapter) => chapter.index === lastAnchor) + 3)
    : scopedChapters;
  const chapterContext = currentChapterContext(boundaries, targetChapterIndexes);
  const retrievalQuery = [
    `为${scope}规划具体章节`,
    anchors.length ? chapterContext : '',
    targetChapterIndexes?.length ? `目标章节：第${targetChapterIndexes.join('、')}章` : '',
    insertAfterIndex !== undefined ? `插入边界：第${insertAfterIndex}章之后` : '',
    authorInstruction ? `作者要求：${authorInstruction}` : '',
  ].filter(Boolean).join('\n');
  const context = buildNovelCharacterContext(novel, retrievalQuery, '', undefined,
    anchors.length ? { chapterIndex: firstAnchor } : undefined).slice(0, 12000);
  const previous: string[] = [];
  const schemes: ChapterScheme[] = [];
  let tokens = 0;
  for (let candidateIndex = 0; candidateIndex < 3; candidateIndex += 1) {
    const differenceInstruction = candidateIndex === 0
      ? '先给出最贴近作者已写内容的自然扩展。'
      : `必须与前面方案在新增经历、事件组合或展开视角上有实质差异，不得只换标题或改写同一批事件。前面方案摘要：${previous.join('\n')}`;
    const groupEnd = scopedChapters.at(-1)?.index;
    const localRule = targetChapterIndexes?.length
      ? `这是局部重拟，只能替换连续章节 ${targetChapterIndexes.join('、')} 的内容；其他章节是只读边界，不得改写、删除、重排或提前完成。方案摘要必须说明与前后章的衔接风险。`
      : insertAfterIndex !== undefined
        ? `这是新增插入，只能在第${insertAfterIndex}章之后提出新的连续章节；第${insertAfterIndex}章之前和其后的既有章节都是只读边界，不得改写、删除、重排或提前完成。方案摘要必须说明插入内容如何衔接前后边界。`
        : groupEnd !== undefined
          ? `这是在现有章节之后继续规划，只能提出接在第${groupEnd}章之后的新章节；现有章节全部只读，不得改写、删除、重排或提前完成。`
          : chapterCount
            ? `先从已有卷纲提取必定发生的核心事件，并在事件之间的时间跨度、历练留白与人物群像处合理补充过渡与支线，使总章数贴近作者预期（约${chapterCount}章，建议落在 ${Math.max(1, Math.round(chapterCount * 0.85))}–${Math.max(chapterCount, Math.round(chapterCount * 1.15))} 章之间），不要草草压缩成十来章收尾。`
            : '先从已有卷纲推导值得发生的经历，再按内容容量分章；不要机械填满章数。';
    const specification = [
      chapterCount ? `作者给出的章数预期为约${chapterCount}章，请认真围绕该体量展开铺垫、日常过渡与群像支线，保持在目标章数附近（±15% 内），不要无故大幅缩水。` : '作者未指定章数，请按内容需要决定。',
      wordBudget ? `每章约${wordBudget}字只是篇幅参考，不是硬性字数，请据此把握每章事件密度。` : '',
      '允许时间跳跃、途中经历、人物各自生活、见闻和关系变化；一个事件可跨多章，连续事件的章节标题可带序号，也可按人物或场景命名。不要为了凑字数强行添加反派、秘境或重大冲突。',
    ].filter(Boolean).join('\n');
    const messages: OpenAIChatMessage[] = [
      { role: 'system', content: [
        '你是中文长篇小说的章节规划编辑，只输出 JSON。',
        '卷纲规定阶段方向；你负责把作者明确的关键节点与空白处可写的具体经历组织成可执行章纲。已确定的事件、时间关系、人物结果和只读章节必须保留，不要擅自改变。',
        '返回格式：{"title":"方案名","summary":"完整章节走向","additions":"本方案新增了什么经历，以及它们为何值得保留","chapters":[{"title":"章节标题","goal":"本章具体发生什么、人物如何行动、状态如何变化","endingHook":"可选章末衔接","sceneEnd":true,"characterChange":"可选人物变化","foreshadowing":"可选线索"}]}。章节数组只写本次范围；每章必须有独立推进。',
        localRule,
        authorInstruction ? `【作者明确要求·最高优先级】\n${authorInstruction}` : '',
        specification,
        buildContentBanPrompt(contentBans),
        `【作品上下文】\n${context}`,
        `【全书主线】\n${outline.summary || '（未填写）'}`,
        `【${scope}卷纲】\n${volume ? getVolumeSynopsis(volume) || '（未填写）' : '（无分卷卷纲）'}`,
        `【现有章节与边界】\n${chapterContext}`,
        `【已定稿正文摘要】\n${proseContext(novel, targetChapterIndexes, insertAfterIndex)}`,
      ].filter(Boolean).join('\n\n') },
      { role: 'user', content: `${differenceInstruction}\n请生成第${candidateIndex + 1}套完整方案。所有时间跳跃必须在对应章节目标中明确写出时间关系或经过的时间，不得用连续场景掩盖跳跃。` },
    ];
    if (signal?.aborted) throw new Error('章节方案生成已取消。');
    const result = await requestCompletion({
      responseFormat: 'json',
      validateJson: (value) => Boolean(objectValue(value)),
      apiSettings: { ...apiSettings, streamingEnabled: false, thinkingDisabled: true },
      messages,
      purpose: 'novel-chapter-scheme',
      signal,
      maxTokens: Math.min(Math.max(apiSettings.maxTokens || 6000, chapterCount ? chapterCount * 450 : 4000, 4000), 32000),
      temperature: 0.62 + candidateIndex * 0.04,
    });
    if (signal?.aborted) throw new Error('章节方案生成已取消。');
    if (isTruncationFinishReason(result.finishReason)) throw new Error(`第${candidateIndex + 1}套章节方案被截断，请缩小本次规划范围后重试。`);
    if (!result.content.trim()) throw new Error(`第${candidateIndex + 1}套章节方案为空，原章纲已保留。`);
    const payload = parsePayload(result.content);
    const scheme = parseScheme(payload.scheme ?? payload);
    const normalizedGoals = scheme.chapters.map((chapter) => chapter.goal.replace(/\s+/gu, '')).join('\u0001');
    if (schemes.some((candidate) => candidate.chapters.map((chapter) => chapter.goal.replace(/\s+/gu, '')).join('\u0001') === normalizedGoals)) {
      throw new Error('模型返回了重复的章节方案，请重新生成。');
    }
    schemes.push(scheme);
    previous.push(`方案${candidateIndex + 1}《${scheme.title}》：${scheme.summary}；新增：${scheme.additions}`);
    tokens += (result.promptTokens ?? 0) + (result.completionTokens ?? 0);
  }
  return { schemes, tokens };
}
