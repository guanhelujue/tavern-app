import type { Novel, NovelOutline, NovelVolumeChapter, NovelVolumePlan } from '@/types/tavern';
import { cloneNovelOutline } from '@/utils/novel-outline-proposals';
import { getChapterPlans, getOutlineChapters, getVolumeSynopsis } from '@/utils/novel-outline-structure';

export const emptyOutline = (): NovelOutline => ({ summary: '', volumes: [], updatedAt: new Date(0).toISOString() });

export function volumeOrdinal(position: number): string {
  const digits = '零一二三四五六七八九';
  const units: [number, string][] = [[100000000, '亿'], [10000, '万'], [1000, '千'], [100, '百'], [10, '十']];
  const spell = (value: number): string => {
    if (value < 10) return digits[value];
    const [unit, label] = units.find(([size]) => value >= size)!;
    const remainder = value % unit;
    return spell(Math.floor(value / unit)) + label + (remainder ? (remainder < unit / 10 ? '零' : '') + spell(remainder) : '');
  };
  return `卷${spell(position).replace(/^一十/, '十')}`;
}

export function scopedOutline(novel: Novel | undefined): NovelOutline | undefined {
  return novel?.outline;
}

export function volumeRanges(outline: NovelOutline) {
  return outline.volumes.map((volume) => {
    const indexes = volume.chapters.map((chapter) => chapter.index);
    return { id: volume.id, start: indexes.length ? Math.min(...indexes) : 0, end: indexes.length ? Math.max(...indexes) : 0, count: indexes.length };
  });
}

export function simplifyVolume(volume: NovelVolumePlan): NovelVolumePlan {
  const next = { ...volume, summary: getVolumeSynopsis(volume) };
  delete next.tone;
  delete next.foreshadowing;
  delete next.handoff;
  delete next.plannedChapterCount;
  delete next.wordsPerChapter;
  return next;
}

/** Chapter numbers remain stable because saved prose is associated by index. */
export function nextChapterIndex(outline: NovelOutline, proseIndexes: number[] = []) {
  return Math.max((outline.baseChapterIndex ?? 1) - 1, ...getOutlineChapters(outline).map((chapter) => chapter.index), ...proseIndexes) + 1;
}

export function setChapterPlans(outline: NovelOutline, volumeId: string | undefined, chapters: NovelVolumeChapter[]): NovelOutline {
  if (volumeId && !outline.volumes.some((volume) => volume.id === volumeId)) throw new Error('当前卷已不存在，请重新选择。');
  return volumeId
    ? { ...outline, volumes: outline.volumes.map((volume) => volume.id === volumeId ? { ...volume, chapters } : volume) }
    : { ...outline, chapters };
}

export function moveChapterPlan(outline: NovelOutline, index: number, volumeId?: string): NovelOutline {
  const next = cloneNovelOutline(outline);
  const chapter = getOutlineChapters(next).find((item) => item.index === index);
  if (!chapter) throw new Error('当前章纲已不存在，请重新选择。');
  if (volumeId && !next.volumes.some((volume) => volume.id === volumeId)) throw new Error('目标卷已不存在。');
  next.chapters = (next.chapters ?? []).filter((item) => item.index !== index);
  next.volumes = next.volumes.map((volume) => ({ ...volume, chapters: volume.chapters.filter((item) => item.index !== index) }));
  return setChapterPlans(next, volumeId, [...getChapterPlans(next, volumeId), chapter].sort((a, b) => a.index - b.index));
}

export function removeVolumeGroup(outline: NovelOutline, volumeId: string): NovelOutline {
  const next = cloneNovelOutline(outline);
  const volume = next.volumes.find((item) => item.id === volumeId);
  if (!volume) throw new Error('当前卷已不存在。');
  next.chapters = [...(next.chapters ?? []), ...volume.chapters].sort((a, b) => a.index - b.index);
  next.volumes = next.volumes.filter((item) => item.id !== volumeId);
  return next;
}

/** Saving metadata never renumbers or edits existing chapter plans. */
export function updateVolumePlan(outline: NovelOutline, volumeId: string, update: Partial<NovelVolumePlan>): NovelOutline {
  if (!outline.volumes.some((volume) => volume.id === volumeId)) throw new Error('当前卷已不存在，请重新选择。');
  const next = cloneNovelOutline(outline);
  next.volumes = next.volumes.map((volume) => volume.id === volumeId ? { ...volume, ...update, id: volume.id, chapters: volume.chapters } : volume);
  return next;
}

export function updateChapterPlan(outline: NovelOutline, volumeId: string | undefined, chapter: NovelVolumeChapter): NovelOutline {
  const next = cloneNovelOutline(outline);
  const chapters = getChapterPlans(next, volumeId);
  if (!chapters.some((item) => item.index === chapter.index)) throw new Error('当前章纲已不存在，请重新选择。');
  return setChapterPlans(next, volumeId, chapters.map((item) => item.index === chapter.index ? { ...chapter } : item));
}

export function addChapterPlan(outline: NovelOutline, volumeId?: string, proseIndexes: number[] = []) {
  const next = cloneNovelOutline(outline);
  const index = nextChapterIndex(next, proseIndexes);
  const chapter: NovelVolumeChapter = { index, title: `第${index}章`, goal: '' };
  return { outline: setChapterPlans(next, volumeId, [...getChapterPlans(next, volumeId), chapter]), chapter };
}

/** A chapter's numeric slots stay fixed when its plan is moved within a volume. */
export function reorderChapterPlans(outline: NovelOutline, volumeId: string | undefined, position: number, direction: -1 | 1): NovelOutline {
  const next = cloneNovelOutline(outline);
  const chapters = getChapterPlans(next, volumeId).slice();
  if (!chapters[position + direction]) return next;
  const slots = chapters.map((chapter) => chapter.index);
  [chapters[position], chapters[position + direction]] = [chapters[position + direction], chapters[position]];
  return setChapterPlans(next, volumeId, chapters.map((chapter, index) => ({ ...chapter, index: slots[index] })));
}

export function positiveInteger(value: string, label: string, maximum = 10000) {
  const number = Number(value);
  if (!Number.isInteger(number) || number < 1 || number > maximum) throw new Error(`${label}请输入1–${maximum}之间的整数。`);
  return number;
}

export type OutlineDifference = { key: string; label: string; before: string; after: string };

function displayDifferenceValue(value: unknown): string {
  if (value === true) return '是';
  if (value === false) return '否';
  return value == null ? '' : String(value);
}

/** Include author constraints as well as chapter text in the review, including deletions. */
export function outlineDifferences(before: NovelOutline, after: NovelOutline): OutlineDifference[] {
  const changes: OutlineDifference[] = [];
  const add = (key: string, label: string, oldValue: unknown, newValue: unknown) => {
    const previous = displayDifferenceValue(oldValue);
    const next = displayDifferenceValue(newValue);
    if (previous !== next) changes.push({ key, label, before: previous, after: next });
  };
  add('summary', '全书总纲', before.summary, after.summary);
  const rootIndexes = new Set([...(before.chapters ?? []), ...(after.chapters ?? [])].map((chapter) => chapter.index));
  for (const index of rootIndexes) {
    const previous = before.chapters?.find((chapter) => chapter.index === index);
    const next = after.chapters?.find((chapter) => chapter.index === index);
    for (const [key, label] of [['title', '标题'], ['goal', '情节'], ['targetWords', '大致字数'], ['characterChange', '人物变化'], ['foreshadowing', '伏笔'], ['endingHook', '章末衔接'], ['sceneEnd', '场景收束']] as const) {
      add(`ungrouped-${index}-${key}`, `未分卷 · 第${index}章 · ${label}`, previous?.[key], next?.[key]);
    }
  }
  const ids = new Set([...before.volumes, ...after.volumes].map((volume) => volume.id));
  for (const id of ids) {
    const previous = before.volumes.find((volume) => volume.id === id);
    const next = after.volumes.find((volume) => volume.id === id);
    const volumeNumber = [...before.volumes, ...after.volumes].findIndex((volume) => volume.id === id) + 1;
    const name = next?.title || previous?.title || `第${volumeNumber}卷`;
    for (const [key, label] of [['title', '卷名'], ['summary', '本卷梗概'], ['plannedChapterCount', '计划章数'], ['wordsPerChapter', '每章字数'], ['tone', '节奏基调'], ['foreshadowing', '伏笔边界']] as const) {
      add(`${id}-${key}`, `${name} · ${label}`, previous?.[key], next?.[key]);
    }
    add(`${id}-incoming`, `${name} · 前卷衔接`, previous?.handoff?.incoming, next?.handoff?.incoming);
    add(`${id}-outgoing`, `${name} · 卷末状态`, previous?.handoff?.outgoing, next?.handoff?.outgoing);
    const indexes = new Set([...(previous?.chapters ?? []), ...(next?.chapters ?? [])].map((chapter) => chapter.index));
    for (const index of indexes) {
      const oldChapter = previous?.chapters.find((chapter) => chapter.index === index);
      const chapter = next?.chapters.find((item) => item.index === index);
      for (const [key, label] of [['title', '标题'], ['goal', '情节'], ['targetWords', '大致字数'], ['characterChange', '人物变化'], ['foreshadowing', '伏笔'], ['endingHook', '章末衔接'], ['sceneEnd', '场景收束']] as const) {
        add(`${id}-${index}-${key}`, `${name} · 第${index}章 · ${label}`, oldChapter?.[key], chapter?.[key]);
      }
    }
  }
  return changes;
}
