import { DEFAULT_NOVEL_SYSTEM_PROMPT } from '@/constants/novel-memory';
import { requestPlainCompletion } from '@/services/llm';
import type { ApiSettings } from '@/types/tavern';

function resolveNovelCreateMaxTokens(value: number | undefined, fallback: number) {
  return Math.max(256, Math.min(8192, Math.round(value ?? fallback)));
}

export async function polishNovelSystemPrompt({
  apiSettings,
  novelCreateMaxTokens,
  draft,
  userNote = '',
  novelContext,
  signal,
}: {
  apiSettings: ApiSettings;
  novelCreateMaxTokens?: number;
  draft: string;
  userNote?: string;
  /** Optional novel blurb so polish stays on-theme. */
  novelContext?: {
    name?: string;
    /** Unified work intro (display / create basis; not chat injection). */
    intro?: string;
    /** @deprecated Prefer intro */
    shortIntro?: string;
    /** @deprecated Prefer intro */
    detailedIntro?: string;
  };
  signal?: AbortSignal;
}): Promise<string> {
  const seed = draft.trim() || DEFAULT_NOVEL_SYSTEM_PROMPT;
  const intro =
    novelContext?.intro?.trim() ||
    [novelContext?.shortIntro?.trim(), novelContext?.detailedIntro?.trim()]
      .filter(Boolean)
      .join('\n\n');
  const contextLines = [
    novelContext?.name?.trim() ? `名称：${novelContext.name.trim()}` : '',
    intro ? `作品介绍：${intro.slice(0, 600)}` : '',
  ].filter(Boolean);

  const raw = await requestPlainCompletion({
    apiSettings: {
      ...apiSettings,
      streamingEnabled: false,
      thinkingDisabled: true,
      maxTokens: resolveNovelCreateMaxTokens(novelCreateMaxTokens, 2500),
      temperature: Math.min(apiSettings.temperature, 0.65),
    },
    purpose: 'utility-create',
    signal,
    messages: [
      {
        role: 'system',
        content: `你是小说写作提示词编辑。把用户草稿润色成可用于正文写作的中文系统提示词。
要求：
1. 只输出润色后的提示词正文，不要 Markdown 代码块、标题、前后解释。
2. 默认第三人称小说叙事（不是第二人称带入扮演）；可保留用户指定的文风要求。
3. 只写叙事引擎规则：视角、连贯、人设/记忆一致性、可续写；附加规则由独立的写作 MOD 配置负责。
4. 可用简短条目，控制在约 150～350 字，避免空话与重复。`,
      },
      {
        role: 'user',
        content: [
          contextLines.length ? `【小说上下文】\n${contextLines.join('\n')}` : '',
          `【当前草稿】\n${seed}`,
          userNote.trim() ? `【用户补充要求】\n${userNote.trim()}` : '',
          '请润色为可注入的小说系统提示词。',
        ]
          .filter(Boolean)
          .join('\n\n'),
      },
    ],
  });

  const polished = raw
    .trim()
    .replace(/^```(?:text|markdown)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  if (!polished) {
    throw new Error('AI 未返回可用的提示词。');
  }

  return polished;
}

/**
 * Summarize a novel sample into a short【文风】directive for the system prompt.
 */
export async function summarizeWritingStyleFromNovelSample({
  apiSettings,
  novelCreateMaxTokens,
  sampleText,
  maxChars = 160,
  sourceName = '',
  signal,
}: {
  apiSettings: ApiSettings;
  novelCreateMaxTokens?: number;
  sampleText: string;
  maxChars?: number;
  sourceName?: string;
  signal?: AbortSignal;
}): Promise<string> {
  const sample = sampleText.trim();
  if (!sample) {
    throw new Error('没有可用的小说样本文本。');
  }

  const cap = Math.max(60, Math.min(300, Math.round(maxChars)));
  const raw = await requestPlainCompletion({
    apiSettings: {
      ...apiSettings,
      streamingEnabled: false,
      thinkingDisabled: true,
      maxTokens: resolveNovelCreateMaxTokens(novelCreateMaxTokens, 800),
      temperature: Math.min(apiSettings.temperature, 0.55),
    },
    purpose: 'utility-create',
    signal,
    messages: [
      {
        role: 'system',
        content: `你是网文/小说文风分析师。根据样本文本，提炼可注入叙事引擎的「文风指令」。
要求：
1. 只输出文风指令正文，不要标题、Markdown、书名号外的解释。
2. 写清：叙事人称与视角、句式节奏、用词气质、对话/心理/环境描写偏好、常见套路或禁忌（如少说教、少排比堆砌等）。
3. 不要复述剧情，不要抄长段原文，不要编造样本文没有的风格。
4. 全文不超过 ${cap} 个汉字（标点计入）。
5. 语气像系统指令，可分 3～6 条短句或短列表。
6. 若样本含多段截取（以 … 分隔），请归纳全书稳定文风，勿当成连续情节。`,
      },
      {
        role: 'user',
        content: [
          sourceName.trim() ? `【来源文件】${sourceName.trim()}` : '',
          `【字数上限】${cap}`,
          '【小说样本（全书多处截取，请归纳稳定文风）】',
          sample,
          '请输出可直接拼进系统提示词的文风指令。',
        ]
          .filter(Boolean)
          .join('\n\n'),
      },
    ],
  });

  const summary = raw
    .trim()
    .replace(/^```(?:text|markdown)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .replace(/^【文风】\s*/u, '')
    .trim();

  if (!summary) {
    throw new Error('AI 未返回可用的文风总结。');
  }

  return summary;
}

/** Edit an author-supplied writing extension without inventing new rules. */
export async function polishWritingExtensionPrompt({
  apiSettings,
  novelCreateMaxTokens,
  draft,
  userNote = '',
  signal,
}: {
  apiSettings: ApiSettings;
  novelCreateMaxTokens?: number;
  draft: string;
  userNote?: string;
  signal?: AbortSignal;
}): Promise<string> {
  const seed = draft.trim();
  if (!seed) throw new Error('请先填写提示词。');
  const raw = await requestPlainCompletion({
    apiSettings: {
      ...apiSettings,
      streamingEnabled: false,
      thinkingDisabled: true,
      maxTokens: resolveNovelCreateMaxTokens(novelCreateMaxTokens, 1200),
      temperature: Math.min(apiSettings.temperature, 0.7),
    },
    purpose: 'utility-create',
    signal,
    messages: [
      {
        role: 'system',
        content: `你是小说提示词编辑。整理用户提供的提示词草稿，使表达清晰、结构简洁。
要求：
1. 只输出润色后的提示词正文，不要 Markdown 代码块、标题或解释。
2. 保留用户原意与已有规则，不扩充新的要求。
3. 按草稿实际内容组织段落，消除重复和歧义。
4. 控制在约 200～500 字。`,
      },
      {
        role: 'user',
        content: [
          `【当前草稿】\n${seed}`,
          userNote.trim() ? `【用户补充要求】\n${userNote.trim()}` : '',
          '请整理这段小说提示词。',
        ]
          .filter(Boolean)
          .join('\n\n'),
      },
    ],
  });

  const polished = raw
    .trim()
    .replace(/^```(?:text|markdown)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  if (!polished) {
    throw new Error('AI 未返回可用的提示词。');
  }

  return polished;
}

