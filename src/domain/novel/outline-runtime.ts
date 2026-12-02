import type { Novel, NovelOutline, NovelVolumeChapter } from '@/types/tavern';
import { getOutlineChapters, getVolumeSynopsis } from '@/utils/novel-outline-structure';

export const NOVEL_OUTLINE_COMPLETED_MARKER = '【大纲已完成】';

export type NovelOutlineRuntime = {
  scope: 'novel';
  scopeName: string;
  outline: NovelOutline;
  previous?: NovelVolumeChapter;
  current: NovelVolumeChapter;
  next?: NovelVolumeChapter;
  targetWords: number;
};

export function flattenNovelOutline(outline?: NovelOutline): NovelVolumeChapter[] {
  return getOutlineChapters(outline);
}

export function parseExplicitChapterIndex(value?: string): number | undefined {
  const match = (value ?? '').slice(0, 500).match(
    /第\s*([0-9]{1,4}|[一二三四五六七八九十百千〇零]+)\s*章/u,
  );
  if (!match) return undefined;
  if (/^\d+$/.test(match[1])) {
    const number = Number.parseInt(match[1], 10);
    return number > 0 ? number : undefined;
  }

  const digits: Record<string, number> = {
    〇: 0, 零: 0, 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9,
  };
  const units: Record<string, number> = { 十: 10, 百: 100, 千: 1000 };
  let total = 0;
  let section = 0;
  for (const character of match[1]) {
    if (character in units) {
      section = (section || 1) * units[character];
      total += section;
      section = 0;
    } else if (character in digits) {
      section = digits[character];
    }
  }
  const number = total + section;
  return number > 0 ? number : undefined;
}

function chapterFromMarker(chapters: NovelVolumeChapter[], marker?: string) {
  const value = marker?.trim() ?? '';
  if (value === NOVEL_OUTLINE_COMPLETED_MARKER) return undefined;

  const explicitIndex = parseExplicitChapterIndex(value);
  if (explicitIndex !== undefined) {
    const indexed = chapters.find((chapter) => chapter.index === explicitIndex);
    if (indexed) return indexed;
  }

  if (value) {
    const titled = chapters.find((chapter) =>
      chapter.title.trim() && (value.includes(chapter.title.trim()) || chapter.title.trim().includes(value)),
    );
    if (titled) return titled;
  }

  return chapters[0];
}

export function resolveNovelOutlineRuntime(
  novel: Novel,
  currentChapterMarker?: string,
): NovelOutlineRuntime | null {
  if (!novel.outline) return null;
  const chapters = flattenNovelOutline(novel.outline);
  const current = chapterFromMarker(chapters, currentChapterMarker);
  if (!current) return null;
  const position = chapters.indexOf(current);
  return {
    scope: 'novel',
    scopeName: novel.name || '当前小说',
    outline: novel.outline,
    previous: chapters[position - 1],
    current,
    next: chapters[position + 1],
    targetWords: Math.max(1000, current.targetWords ?? (novel.continuationSettings?.targetWords || 2000)),
  };
}

/** Resolve an explicit chapter switch, otherwise keep the persisted chapter. */
export function resolveNovelOutlineTurnRuntime(
  novel: Novel,
  userInput?: string,
  persistedChapterMarker?: string,
): NovelOutlineRuntime | null {
  const requestedIndex = parseExplicitChapterIndex(userInput)
    ?? parseExplicitChapterIndex(persistedChapterMarker);
  if (requestedIndex === undefined) return null;

  if (!novel.outline) return null;
  const chapters = flattenNovelOutline(novel.outline);
  const current = chapters.find((chapter) => chapter.index === requestedIndex);
  if (!current) return null;
  const position = chapters.indexOf(current);
  return {
    scope: 'novel',
    scopeName: novel.name || '当前小说',
    outline: novel.outline,
    previous: chapters[position - 1],
    current,
    next: chapters[position + 1],
    targetWords: Math.max(1000, current.targetWords ?? (novel.continuationSettings?.targetWords || 2000)),
  };
}

export function formatNovelOutlineChapterMarker(chapter: NovelVolumeChapter) {
  return `第${chapter.index}章：${chapter.title}`;
}

export function buildNovelOutlineChapterGuidance(runtime: NovelOutlineRuntime | null, options: { includeVolume?: boolean } = {}) {
  if (!runtime) return '';
  const includeVolume = options.includeVolume !== false;
  const volume = runtime.outline.volumes.find((candidate) => candidate.chapters.some((item) => item.index === runtime.current.index));
  return [
    '【整章方向·跨多轮落实】',
    `当前小说：${runtime.scopeName}`,
    `第${runtime.current.index}章《${runtime.current.title}》`,
    `本章目标：${runtime.current.goal}`,
    runtime.current.characterChange ? `人物变化：${runtime.current.characterChange}` : '',
    runtime.current.foreshadowing ? `本章线索：${runtime.current.foreshadowing}` : '',
    runtime.current.endingHook ? `章末衔接：${runtime.current.endingHook}` : '',
    runtime.current.sceneEnd ? '本章在当前场景自然收束，不提前开启下一章。' : '',
    includeVolume && volume ? `所属卷：${volume.title}` : '',
    includeVolume && volume ? `本卷阶段方向：${getVolumeSynopsis(volume)}` : '',
    includeVolume && volume ? '本卷方向仅作背景，本轮不要求完成整章或整卷，不要提前完成整卷目标。' : '',
    includeVolume && !runtime.next ? '当前章纲列表到此为止，不代表故事完结；不要擅自收束大纲外的新章节。' : '',
    includeVolume ? '本章可以分多次回复完成。本轮只推进当前写作范围；除非用户明确要求完成本章，不要提前收束章纲。只输出新增正文。' : '',
  ].filter(Boolean).join('\n');
}
