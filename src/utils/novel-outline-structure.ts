import type { NovelOutline, NovelVolumeChapter, NovelVolumePlan } from '@/types/tavern';

/** Return every planned chapter, including legacy/root-level chapter plans. */
export function getOutlineChapters(outline?: NovelOutline | null): NovelVolumeChapter[] {
  const source = outline;
  return [
    ...(Array.isArray(source?.chapters) ? source.chapters : []),
    ...(Array.isArray(source?.volumes) ? source.volumes : []).flatMap((volume) => Array.isArray(volume.chapters) ? volume.chapters : []),
  ].sort((left, right) => left.index - right.index);
}

/** Return chapter plans for one volume, or root-level plans when no volume is supplied. */
export function getChapterPlans(outline: NovelOutline | null | undefined, volumeId?: string): NovelVolumeChapter[] {
  const source = outline;
  if (!volumeId) return [...(Array.isArray(source?.chapters) ? source.chapters : [])].sort((left, right) => left.index - right.index);
  return [...((Array.isArray(source?.volumes) ? source.volumes : []).find((volume) => volume.id === volumeId)?.chapters ?? [])]
    .sort((left, right) => left.index - right.index);
}

/** Collapse volume metadata and continuity constraints into one author-facing synopsis. */
export function getVolumeSynopsis(volume: NovelVolumePlan): string {
  const summary = volume.summary?.trim() ?? '';
  const add = (value: string | undefined, label: string) => {
    const text = value?.trim() ?? '';
    return text && !summary.includes(text) && !summary.includes(`${label}${text}`) ? `${label}${text}` : '';
  };
  const parts = [
    summary,
    add(volume.tone, '节奏与基调：'),
    add(volume.foreshadowing, '伏笔边界：'),
    add(volume.handoff?.incoming, '前卷衔接：'),
    add(volume.handoff?.outgoing, '卷末状态：'),
    ...(volume.handoff?.unresolvedThreads ?? []).map((item) => add(item, '未解线程：')),
  ].filter(Boolean) as string[];
  return parts.filter((item, index) => parts.indexOf(item) === index).join('\n');
}
