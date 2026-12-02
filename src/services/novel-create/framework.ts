import { extractJsonObject, requestCreateCompletion, resolveNovelCreateMaxTokens, type CreateAiUsage, type NovelFrameworkDraft } from './shared';
import type { ApiSettings } from '@/types/tavern';

type FrameworkAiPayload = { worldName?: string; worldEra?: string; gameRules?: string };

function fillIfEmpty(current: string, next: unknown) {
  const value = typeof current === 'string' ? current : String(current ?? '');
  return value.trim() ? value : typeof next === 'string' ? next.trim() : String(next ?? '').trim();
}

function mergeFrameworkDraft(current: NovelFrameworkDraft, generated: FrameworkAiPayload): NovelFrameworkDraft {
  return {
    ...current,
    worldName: fillIfEmpty(current.worldName, generated.worldName),
    worldEra: fillIfEmpty(current.worldEra, generated.worldEra),
    gameRules: fillIfEmpty(current.gameRules, generated.gameRules),
    worldConflict: '', worldTone: '', mainPlot: '', initialStoryState: '', playerPrivacy: undefined,
    cast: current.cast,
  };
}

function buildFrameworkSystemPrompt() {
  return `你是小说设定助手。根据作品名称与介绍，起草适合写作的世界背景。
主角由用户在「角色设定」中另行添加（使用角色卡 AI 生成按钮）；本阶段只生成世界。
只输出一个 JSON 对象，不要 Markdown，不要解释。

JSON 字段（全中文内容）：
{
  "worldName": "世界名称",
  "worldEra": "适合当前作品的世界设定（时代、生活环境、相关组织与规则等；禁止引入任何具名人物）",
  "gameRules": "作者明确要求在写作时遵守的约束（没有则留空）"
}

要求：
1. 不要生成任何主角字段（playerName / playerProfession / playerAge 等）。
2. 不要生成 cast / 配角列表。
3. worldEra 和 gameRules 中只写世界与规则，不出现任何具名人物；需要涉及人群时，使用符合当前背景的身份或职业泛称。
4. 题材、故事规模和叙事形式以用户的作品介绍为准，不预设人物结构或特殊体系；若某字段用户已有内容，输出里对应键可省略。
5. 必须输出完整可解析的 JSON，不要截断。`;
}

export async function generateNovelFramework({
  apiSettings, novelCreateMaxTokens, novelName, intro, shortIntro, detailedIntro, userBrief = '', current, onUsage, signal,
}: {
  apiSettings: ApiSettings; novelCreateMaxTokens?: number; novelName: string; intro?: string; shortIntro?: string; detailedIntro?: string;
  userBrief?: string; current: NovelFrameworkDraft; onUsage?: (usage: CreateAiUsage) => void; signal?: AbortSignal;
}): Promise<NovelFrameworkDraft> {
  const workIntro = intro?.trim() || [shortIntro?.trim(), detailedIntro?.trim()].filter(Boolean).join('\n\n');
  const userContent = [
    `【小说名称】${novelName.trim() || '未命名'}`,
    workIntro ? `【作品介绍】${workIntro}` : '【作品介绍】（未填写，请根据名称生成世界框架）',
    userBrief.trim() ? `【补充要求】${userBrief.trim()}` : '',
    `【当前已有设定（非空项请勿覆盖）】\n${JSON.stringify({ worldName: current.worldName, worldEra: current.worldEra, worldConflict: current.worldConflict, worldTone: current.worldTone, gameRules: current.gameRules }, null, 2)}`,
    '【硬性约束】worldEra / gameRules 中禁止出现任何具名人物；不要输出 mainPlot / initialStoryState / protagonist / player 字段。',
  ].filter(Boolean).join('\n\n');
  const { raw, usage } = await requestCreateCompletion({
    apiSettings, maxTokens: resolveNovelCreateMaxTokens(novelCreateMaxTokens, 8000), temperature: Math.min(apiSettings.temperature, 0.85), signal,
    purpose: 'create-framework', systemPrompt: buildFrameworkSystemPrompt(), userContent,
    validate: (text) => { const payload = extractJsonObject(text) as Record<string, unknown>; return Boolean(payload && [payload.worldName, payload.worldEra, payload.gameRules].some((value) => typeof value === 'string' && value.trim().length > 0)); },
  });
  const parsed = extractJsonObject(raw) as FrameworkAiPayload;
  if (!parsed || typeof parsed !== 'object') throw new Error('AI 返回格式无效。');
  const merged = mergeFrameworkDraft(current, parsed);
  onUsage?.(usage);
  return merged;
}
