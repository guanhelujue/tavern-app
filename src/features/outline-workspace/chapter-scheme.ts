import type { Novel, NovelOutline, NovelVolumeChapter } from '@/types/tavern';
import { cloneNovelOutline } from '@/utils/novel-outline-proposals';
import { getChapterPlans, getOutlineChapters } from '@/utils/novel-outline-structure';

export function protectedChapterIndexes(novel?: Novel): number[] {
  return [...new Set([
    ...(novel?.chapters ?? []).map((chapter) => chapter.index),
    ...(novel?.novelGenerationJobs ?? []).filter((job) => job.kind === 'write' && job.status !== 'completed' && job.status !== 'cancelled')
      .flatMap((job) => job.chapterIndex === undefined ? [] : [job.chapterIndex]),
  ])];
}

/** Keep the chapter number in the directory/index; model-provided titles are names only. */
export function normalizeChapterSchemeTitle(title: string): string {
  return title.trim().replace(/^第\s*\d+\s*章\s*[:：.、\-—]?\s*/u, '').trim();
}

/** Reflow unwritten plans only. Chapter numbers already linked to prose are fixed. */
export function applyChapterScheme({ outline, volumeId, chapters, targetIndexes = [], proseIndexes = [], insertAfterIndex }: {
  outline: NovelOutline;
  volumeId?: string;
  chapters: Omit<NovelVolumeChapter, 'index'>[];
  targetIndexes?: number[];
  proseIndexes?: number[];
  insertAfterIndex?: number;
}): NovelOutline {
  if (volumeId && !outline.volumes.some((volume) => volume.id === volumeId)) throw new Error('当前卷已不存在。');
  const normalizedChapters = chapters.map((chapter) => ({ ...chapter, title: normalizeChapterSchemeTitle(chapter.title) }));
  if (!normalizedChapters.length || normalizedChapters.some((chapter) => !chapter.title || !chapter.goal.trim())) throw new Error('请填写每章的标题和章纲。');
  const group = getChapterPlans(outline, volumeId).slice().sort((a, b) => a.index - b.index);
  const selected = new Set(targetIndexes);
  const locked = new Set(proseIndexes);
  if (selected.size !== targetIndexes.length || targetIndexes.some((index) => !group.some((chapter) => chapter.index === index))) throw new Error('选中的章纲已不存在。');
  if (targetIndexes.some((index) => locked.has(index))) throw new Error('已建立正文的章节不能重新分章，请在正文编辑器中修改。');
  const positions = group.flatMap((chapter, position) => selected.has(chapter.index) ? [position] : []);
  if (positions.length && positions.at(-1)! - positions[0] + 1 !== positions.length) throw new Error('局部重拟请选择连续的章节。');
  if (insertAfterIndex !== undefined && !group.some((chapter) => chapter.index === insertAfterIndex)) throw new Error('插入位置已不存在。');

  type Entry = { chapter?: NovelVolumeChapter; groupId?: string; originalIndex?: number; added?: Omit<NovelVolumeChapter, 'index'> };
  const original: Entry[] = [
    ...(outline.chapters ?? []).map((chapter) => ({ chapter, originalIndex: chapter.index })),
    ...outline.volumes.flatMap((volume) => volume.chapters.map((chapter) => ({ chapter, groupId: volume.id, originalIndex: chapter.index }))),
  ];
  // Prose can exist without an outline row. Its number is still reserved.
  for (const index of locked) if (!original.some((entry) => entry.originalIndex === index)) original.push({ originalIndex: index });
  original.sort((a, b) => a.originalIndex! - b.originalIndex!);
  if (new Set(original.map((entry) => entry.originalIndex)).size !== original.length) throw new Error('现有章号重复，请先修正章纲。');
  const startIndex = positions.length ? group[positions[0]].index
    : insertAfterIndex !== undefined ? insertAfterIndex + 1
      : group.length ? group.at(-1)!.index + 1
        : Math.max((outline.baseChapterIndex ?? 1) - 1, ...original.map((entry) => entry.originalIndex!)) + 1;
  const before = original.filter((entry) => entry.originalIndex! < startIndex);
  const after = original.filter((entry) => entry.originalIndex! >= startIndex && !selected.has(entry.originalIndex!));
  const entries: Entry[] = [...before, ...normalizedChapters.map((added) => ({ added, groupId: volumeId })), ...after];
  const next = cloneNovelOutline(outline);
  const resolved: { chapter: NovelVolumeChapter; groupId?: string }[] = [];
  let cursor = startIndex;
  for (const entry of entries) {
    if (entry.originalIndex !== undefined && entry.originalIndex < startIndex) {
      if (entry.chapter) resolved.push({ chapter: { ...entry.chapter }, groupId: entry.groupId });
      continue;
    }
    if (entry.originalIndex !== undefined && locked.has(entry.originalIndex) && cursor > entry.originalIndex) {
      throw new Error(`新增内容会挤占已有正文的第${entry.originalIndex}章。请减少此处章数，或在已写章节之后补充。`);
    }
    const index = Math.max(cursor, entry.originalIndex ?? cursor);
    if (entry.chapter || entry.added) resolved.push({ chapter: { ...(entry.chapter ?? entry.added!), index }, groupId: entry.groupId });
    cursor = index + 1;
  }
  if (next.chapters || resolved.some((entry) => !entry.groupId)) next.chapters = resolved.filter((entry) => !entry.groupId).map((entry) => entry.chapter);
  next.volumes = next.volumes.map((volume) => ({ ...volume, chapters: resolved.filter((entry) => entry.groupId === volume.id).map((entry) => entry.chapter) }));
  if (getOutlineChapters(next).some((chapter) => locked.has(chapter.index) && !getOutlineChapters(outline).some((originalChapter) => originalChapter.index === chapter.index && JSON.stringify(originalChapter) === JSON.stringify(chapter)))) {
    throw new Error('方案不能改变已关联正文的章纲。');
  }
  return next;
}
