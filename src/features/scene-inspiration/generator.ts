import { requestPlainCompletion } from '../../services/llm';
import { buildWritingPromptExtensionBlocks } from '../../utils/writing-prompt-extensions';
import type { ApiSettings, ContentStyleSettings, Novel, OpenAIChatMessage } from '../../types/tavern';
import type { SceneInspirationChatMessage } from './domain';
import { getOutlineChapters } from '../../utils/novel-outline-structure';
import { parseExplicitChapterIndex } from '../../services/novel-outline-runtime';

import { ensureNovelLoreEntries, getStoryLoreSource, selectNovelLore } from '../../utils/novel-lore';

export type InspirationContinuity = 'continuous' | 'single';

export const INSPIRATION_HISTORY_LIMIT = 12;
export const INSPIRATION_HISTORY_CHAR_BUDGET = 8_000;
export const INSPIRATION_CONTEXT_CHAR_BUDGET = 12_000;

function readText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : value == null ? '' : String(value).trim();
}

export function isChapterContinuationIntent(prompt: string): boolean {
  const normalized = prompt.trim().replace(/[。！!？?，,\s]+$/g, '');
  return /^(下一章|继续写(?:下一章|正文)?|接着写(?:下一章|正文)?|续写下一章|写下一章|进入下一章)$/.test(normalized);
}

export function trimInspirationHistory(
  messages: SceneInspirationChatMessage[],
  limit = INSPIRATION_HISTORY_LIMIT,
  budget = INSPIRATION_HISTORY_CHAR_BUDGET,
): SceneInspirationChatMessage[] {
  const selected: SceneInspirationChatMessage[] = [];
  let used = 0;
  for (let index = messages.length - 1; index >= 0 && selected.length < limit; index -= 1) {
    const message = messages[index];
    const remaining = budget - used;
    if (remaining <= 0) break;
    const content = message.content.trim().slice(-remaining);
    if (!content) continue;
    selected.unshift({ ...message, content });
    used += content.length;
  }
  return selected;
}

function normalizeSearchText(value: string): string {
  return value.normalize('NFKC').toLocaleLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '');
}

function buildCharacterContext(novel: Novel, prompt: string): string {
  const query = normalizeSearchText(prompt);
  const cast = novel.cast ?? [];
  const matching = cast.filter((character) => [character.name, ...(character.aliases ?? [])]
    .some((name) => {
      const normalized = normalizeSearchText(readText(name));
      return normalized && query.includes(normalized);
    }));
  const protagonists = cast.filter((character) => character.isProtagonist);
  const selected = [...new Set([...matching, ...protagonists])];
  const fallback = selected.length ? [] : cast.slice(0, 12);
  return [...new Set([...selected, ...fallback])].slice(0, 12).map((character) => [
    character.name,
    character.aliases?.length ? `别名：${character.aliases.join('、')}` : '',
    character.profession,
    character.age,
    character.personality,
    character.motive,
  ].filter(Boolean).join('｜')).filter(Boolean).join('\n');
}

function buildPublicNovelContext(novel: Novel, prompt = ''): string {
  const chapterMention = prompt.match(/第\s*[\d一二两三四五六七八九十百千〇零]+\s*章/u)?.[0]
    ?? prompt.match(/(?:^|[^\d])(\d{1,4})\s*章/u)?.[1];
  const requestedChapter = chapterMention
    ? parseExplicitChapterIndex(chapterMention.startsWith('第') ? chapterMention.replace(/两/g, '二') : `第${chapterMention}章`)
    : undefined;
  const chapters = getOutlineChapters(novel.outline);
  const targetOutline = requestedChapter === undefined ? chapters.slice(0, 40) : chapters
    .filter((chapter) => Math.abs(chapter.index - requestedChapter) <= 2)
    .sort((left, right) => (left.index === requestedChapter ? -1 : right.index === requestedChapter ? 1 : left.index - right.index));
  const outline = targetOutline.map((chapter) => `第${chapter.index}章《${chapter.title}》：${chapter.goal}`).join('\n');
  const recent = (novel.chapters ?? []).filter((chapter) => chapter.status === 'final' && (requestedChapter === undefined || chapter.index <= requestedChapter))
    .sort((a, b) => a.index - b.index).slice(-6)
    .map((chapter) => `第${chapter.index}章《${chapter.title}》：${chapter.summary}`).join('\n');
  const worldSections = [
    readText(novel.worldName) ? `【世界】${readText(novel.worldName)}` : '',
    readText(novel.worldEra) ? `【世界设定】\n${readText(novel.worldEra)}` : '',
  ];
  const available = ensureNovelLoreEntries(novel).filter(entry => requestedChapter === undefined || (getStoryLoreSource(entry)?.chapter ?? 0) <= requestedChapter);
  const lore = selectNovelLore(available, prompt, 1600).selected.map(match => match.content);
  const selectedCast = buildCharacterContext(novel, prompt);
  const focusedSections = [
    outline ? `【当前大纲】\n${outline}` : '',
    recent ? `【最近定稿摘要】\n${recent}` : '',
    selectedCast ? `【公开角色卡】\n${selectedCast}` : '',
  ];
  const sections = [novel.gameRules?.trim() ? `【作者约束】\n${novel.gameRules.trim()}` : '', ...lore, ...focusedSections, ...worldSections].filter(Boolean);
  let remaining = INSPIRATION_CONTEXT_CHAR_BUDGET;
  return sections.map((section) => {
    if (remaining <= 0) return '';
    const selected = section.slice(0, remaining);
    remaining -= selected.length;
    return selected;
  }).filter(Boolean).join('\n\n');
}

export function buildSceneInspirationSystemPrompt(
  novel: Novel,
  writingExtensions?: Partial<ContentStyleSettings>,
  prompt = '',
): string {
  return [
    '你是一个小说灵感对话助手。',
    '下面是作品世界观，只作为回答时的背景。',
    `【作品】${readText(novel.name) || '未命名小说'}`,
    buildPublicNovelContext(novel, prompt),
    ...buildWritingPromptExtensionBlocks(writingExtensions),
    '用户的提示词是主要要求，直接围绕它回答。不强制使用大纲、卡片或 JSON；除非用户要求，否则使用自然中文。',
  ].filter(Boolean).join('\n\n');
}

/** One prompt in, one reply out. Continuous mode keeps a bounded local discussion context. */
export async function requestSceneInspirationReply({
  apiSettings,
  novel,
  writingExtensions,
  prompt,
  history = [],
  continuity = 'continuous',
  signal,
}: {
  apiSettings: ApiSettings;
  novel: Novel;
  writingExtensions?: Partial<ContentStyleSettings>;
  prompt: string;
  history?: SceneInspirationChatMessage[];
  continuity?: InspirationContinuity;
  signal?: AbortSignal;
}): Promise<string> {
  const content = prompt.trim();
  if (!content) throw new Error('请先输入你想问的灵感问题。');

  const conversation = continuity === 'continuous' ? trimInspirationHistory(history) : [];
  const reply = await requestPlainCompletion({
    apiSettings: {
      ...apiSettings,
      streamingEnabled: false,
      maxTokens: Math.max(1200, Math.min(apiSettings.maxTokens || 3200, 6000)),
    },
    purpose: 'create-inspiration',
    signal,
    messages: [
      { role: 'system', content: buildSceneInspirationSystemPrompt(novel, writingExtensions, [content, ...conversation.map(message => message.content)].join('\n')) },
      ...conversation.map<OpenAIChatMessage>((message) => ({ role: message.role, content: message.content })),
      { role: 'user', content },
    ],
  });

  const normalized = reply.trim();
  if (!normalized) throw new Error('模型没有返回内容，请重试。');
  return normalized;
}
