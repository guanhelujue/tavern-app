import type { ApiSettings, NovelChapter, OpenAIChatMessage } from '@/types/tavern';

/** Conservative token estimate for mixed Chinese/Latin writing prompts. */
export function estimateWritingTextTokens(text: string): number {
  const cjk = (text.match(/[\u3400-\u9fff]/gu) ?? []).length;
  return Math.ceil(cjk + (text.length - cjk) / 4);
}

/** Truncate at a Unicode code-point boundary while keeping the result within the token limit. */
export function truncateWritingTextToTokens(text: string, limit: number): string {
  if (limit < 1) return '';
  if (estimateWritingTextTokens(text) <= limit) return text;
  let remainingUnits = Math.floor(limit) * 4 - 1; // Reserve the ellipsis.
  let end = 0;
  for (const character of text) {
    const units = /[\u3400-\u9fff]/u.test(character) ? 4 : character.length;
    if (units > remainingUnits) break;
    remainingUnits -= units;
    end += character.length;
  }
  return text.slice(0, end).trimEnd() + '…';
}

export function estimateWritingTokens(messages: readonly Pick<OpenAIChatMessage, 'content'>[]): number {
  return messages.reduce((sum, message) => {
    return sum + estimateWritingTextTokens(message.content ?? '') + 4;
  }, 0);
}

type WritingWindow = Pick<ApiSettings, 'contextWindowTokens' | 'maxTokens'>;

// A separator must occupy the whole line. Punctuation within dialogue and
// paragraph breaks alone do not start a new scene.
const SCENE_DIVIDER = /^(?:(?:[-—*_][ \t]*){3,}|⁂)$/u;
const SCENE_HEADING = /^(?:#{1,6}[ \t]+\S|(?:场景|地点|时间|转场)[ \t]*[:：][ \t]*\S)/u;
const NARRATED_TIME_JUMP = /^(?:(?:翌日|次日|第二天)(?:一早|清晨|凌晨|早晨|午后|傍晚|夜里)?|(?:数|几|多|[一二两三四五六七八九十百千\d]+)(?:天|日|个月|年)(?:以后|之后|后))[，,。]/u;

/** Recognize explicit cues at the start of a narrative line, not time words inside dialogue. */
export function opensWithSceneBreak(text: string) {
  const line = text.trimStart().split(/[\r\n]/u, 1)[0].trim();
  return SCENE_DIVIDER.test(line) || SCENE_HEADING.test(line) || NARRATED_TIME_JUMP.test(line);
}

export function selectChapterContinuity(chapter: NovelChapter, maxChars: number, handoffOnly = false): NovelChapter | null {
  const text = chapter.content;
  const limit = Math.floor(maxChars);
  if (limit < 1) return null;
  const lines = [...text.matchAll(/[^\r\n]+/gu)].filter((line) => line[0].trim());
  let end = lines.length - 1;
  while (end >= 0 && (SCENE_DIVIDER.test(lines[end][0].trim()) || SCENE_HEADING.test(lines[end][0].trim()))) end--;
  if (end < 0) return null;

  let first = handoffOnly ? end : 0;
  if (!handoffOnly) {
    for (let i = end; i >= 0; i--) {
      const line = lines[i][0].trim();
      if (SCENE_DIVIDER.test(line)) { first = i + 1; break; }
      if (NARRATED_TIME_JUMP.test(line)) { first = i; break; }
      if (SCENE_HEADING.test(line)) {
        first = i;
        while (first > 0 && SCENE_HEADING.test(lines[first - 1][0].trim())) first--;
        break;
      }
    }
  }
  if (first === 0 && end === lines.length - 1 && text.length <= limit) return chapter;
  const endOffset = lines[end].index + lines[end][0].trimEnd().length;
  // Prefer whole prose paragraphs. Slice inside a paragraph only if the
  // last paragraph alone is larger than the available character/token budget.
  while (first < end && endOffset - lines[first].index > limit) first++;
  let startOffset = Math.max(lines[first].index, endOffset - limit);
  if (startOffset > 0 && /[\uDC00-\uDFFF]/u.test(text[startOffset])) startOffset++;
  const content = text.slice(startOffset, endOffset).trim();
  if (!content) return null;
  const title = chapter.title.endsWith('（节选）') ? chapter.title : `${chapter.title}（节选）`;
  return { ...chapter, title, content };
}

function availableInputTokens(apiSettings: WritingWindow) {
  const contextWindow = typeof apiSettings.contextWindowTokens === 'number' && Number.isFinite(apiSettings.contextWindowTokens)
    ? Math.max(4_096, Math.round(apiSettings.contextWindowTokens))
    : 32_000;
  const outputBudget = Math.max(256, Math.round(apiSettings.maxTokens));
  const safety = 1_024;
  const inputBudget = contextWindow - outputBudget - safety;
  if (inputBudget <= 0) throw new Error('模型输出预算占满上下文窗口，请检查模型的上下文与最大输出配置。');
  return inputBudget;
}

/** Keep the newest passages first and spend any remaining space on the preceding scene. */
export function fitWritingHistory<T extends Pick<OpenAIChatMessage, 'content'>>(
  chapters: NovelChapter[],
  apiSettings: WritingWindow,
  compose: (prior: NovelChapter[]) => T[],
): T[] {
  const limit = availableInputTokens(apiSettings);
  let start = 0;
  let best = compose(chapters);
  while (estimateWritingTokens(best) > limit && start < chapters.length) {
    start++;
    best = compose(chapters.slice(start));
  }
  if (start === chapters.length) assertWritingContextBudget(best, apiSettings);
  if (!start) return best;

  const older = chapters[start - 1];
  const recent = chapters.slice(start);
  let lo = 1;
  let hi = older.content.length - 1;
  while (lo <= hi) {
    const length = Math.floor((lo + hi) / 2);
    const excerpt = selectChapterContinuity(older, length);
    if (!excerpt) { lo = length + 1; continue; }
    const messages = compose([excerpt, ...recent]);
    if (estimateWritingTokens(messages) <= limit) {
      best = messages;
      lo = length + 1;
    } else {
      hi = length - 1;
    }
  }
  return best;
}

export function assertWritingContextBudget(
  messages: readonly Pick<OpenAIChatMessage, 'content'>[],
  apiSettings: WritingWindow,
) {
  const inputBudget = availableInputTokens(apiSettings);
  const estimatedTokens = estimateWritingTokens(messages);
  if (estimatedTokens > inputBudget) {
    throw new Error(`本轮正文上下文约 ${estimatedTokens} tokens，超过当前模型可用输入预算 ${inputBudget} tokens；请使用更大的模型上下文窗口，或在模型设置中调低预留输出后重试。`);
  }
  return { estimatedTokens, inputBudget };
}
