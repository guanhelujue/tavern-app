import { requestCompletionWithUsage } from '@/services/llm';
import { extractAiJsonObject } from '@/utils/ai-json';
import { recoverStructuredResponse } from '@/services/structured-response';
import type { ApiSettings, NovelCastCharacter } from '@/types/tavern';
import type { NovelPlayerProfileFields } from '@/utils/novel-player';

export type CreateAiUsage = { promptTokens: number; completionTokens: number; modelId?: string };
export type SupportingCharacterSourceSection = { label: string; content: string };
export type SupportingCharacterCandidate = { name: string; role?: string; evidence: string[]; sourceLabel?: string };
export const NOVEL_CREATE_USAGE_TASKS = { framework: 'create-framework', cast: 'create-cast', lore: 'create-lore', supporting: 'create-supporting' } as const;
export function mergeUsage(a: CreateAiUsage, b: CreateAiUsage): CreateAiUsage {
  return { promptTokens: (a.promptTokens ?? 0) + (b.promptTokens ?? 0), completionTokens: (a.completionTokens ?? 0) + (b.completionTokens ?? 0), modelId: b.modelId ?? a.modelId };
}

export type NovelFrameworkDraft = {
  playerName: string; playerPersona: string; playerMotive: string;
} & NovelPlayerProfileFields & {
  worldName: string; worldEra: string; worldConflict: string; worldTone: string;
  mainPlot: string; initialStoryState: string; gameRules: string; cast: NovelCastCharacter[];
};

export const NOVEL_CREATE_JSON_RETRY_HINT =
  '（上次输出未通过 JSON 校验。请重新输出：只输出符合原要求的合法 JSON 对象或数组，不要包含任何解释、注释、代码块标记或多余文字。）';

export function toCreateAiUsage(result: { model?: string; promptTokens?: number; completionTokens?: number }): CreateAiUsage {
  return { promptTokens: result.promptTokens ?? 0, completionTokens: result.completionTokens ?? 0, modelId: result.model };
}

export function extractJsonObject(text: string): unknown {
  const parsed = extractAiJsonObject(text);
  if (parsed) return parsed;
  throw new Error('模型未返回可解析的 JSON。');
}

export function resolveNovelCreateMaxTokens(value: number | undefined, fallback: number) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.round(value) : fallback;
}

export async function requestCreateCompletion({ apiSettings, maxTokens, temperature, signal, purpose = 'utility-create', systemPrompt, userContent, validate = (raw: string) => { extractJsonObject(raw); return true; } }: {
  apiSettings: ApiSettings; maxTokens: number; temperature: number; signal?: AbortSignal; purpose?: string;
  systemPrompt: string; userContent: string; validate?: (raw: string, value?: unknown) => boolean;
}): Promise<{ raw: string; value?: unknown; usage: CreateAiUsage }> {
  const settings = { ...apiSettings, streamingEnabled: false, thinkingDisabled: true, maxTokens, temperature };
  const run = (content: string, previous?: string) => requestCompletionWithUsage({
    apiSettings: settings, maxTokens, signal, temperature, purpose, responseFormat: 'json',
    messages: [{ role: 'system', content: systemPrompt }, { role: 'user', content }, ...(previous ? [{ role: 'assistant' as const, content: previous }, { role: 'user' as const, content: '保留已有完整字段，只修复格式并补足原要求中的缺失项。' }] : [])],
  });
  const first = await run(userContent);
  const recovered = await recoverStructuredResponse(first, {
    signal,
    allowPartial: false,
    validate: (value) => validate(JSON.stringify(value), value),
    repair: (repairPrompt) => run(`${userContent}\n\n${NOVEL_CREATE_JSON_RETRY_HINT}\n\n${repairPrompt}`, first.content),
  });
  return {
    raw: recovered.content,
    value: recovered.jsonRecovery.value,
    usage: toCreateAiUsage(recovered),
  };
}
