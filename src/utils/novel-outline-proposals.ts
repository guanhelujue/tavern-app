import type { NovelOutline, NovelOutlinePatch } from '@/types/tavern';
import { getChapterPlans } from '@/utils/novel-outline-structure';

/** Clone the outline before it is placed in a proposal or history snapshot. */
export function cloneNovelOutline(outline: NovelOutline): NovelOutline {
  return {
    ...outline,
    chapters: outline.chapters?.map((chapter) => ({ ...chapter })),
    volumes: outline.volumes.map((volume) => ({
      ...volume,
      chapters: volume.chapters.map((chapter) => ({ ...chapter })),
      handoff: volume.handoff
        ? {
            ...volume.handoff,
            unresolvedThreads: volume.handoff.unresolvedThreads?.slice(),
          }
        : undefined,
    })),
  };
}

/**
 * A small deterministic fingerprint for optimistic proposal validation.
 * This is not a security hash; it only detects edits made after generation.
 */
export function hashNovelOutline(outline: NovelOutline): string {
  const serialized = JSON.stringify(cloneNovelOutline(outline));
  let hash = 2166136261;
  for (let index = 0; index < serialized.length; index += 1) {
    hash ^= serialized.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return `outline-fnv1a-${(hash >>> 0).toString(16).padStart(8, '0')}`;
}

/** Apply a validated domain patch without silently replacing unrelated data. */
export function applyNovelOutlinePatch(
  outline: NovelOutline | undefined,
  patch: NovelOutlinePatch,
): NovelOutline | undefined {
  if (patch.op === 'replace_outline') {
    return cloneNovelOutline(patch.outline);
  }

  if (!outline) {
    return undefined;
  }

  if (patch.op === 'update_volume') {
    if (!outline.volumes.some((volume) => volume.id === patch.volumeId)) {
      return undefined;
    }
    return {
      ...cloneNovelOutline(outline),
      volumes: outline.volumes.map((volume) =>
        volume.id === patch.volumeId ? { ...patch.volume, chapters: patch.volume.chapters.map((chapter) => ({ ...chapter })) } : volume,
      ),
      updatedAt: new Date().toISOString(),
    };
  }

  if (patch.op === 'append_chapters') {
    const volume = patch.volumeId ? outline.volumes.find((item) => item.id === patch.volumeId) : undefined;
    if (patch.volumeId && !volume) return undefined;
    const existingChapters = getChapterPlans(outline, patch.volumeId);
    const existingIndexes = new Set(existingChapters.map((chapter) => chapter.index));
    const otherIndexes = new Set(getChapterPlans(outline).map((chapter) => chapter.index));
    for (const item of outline.volumes) for (const chapter of item.chapters) {
      if (item.id !== patch.volumeId) otherIndexes.add(chapter.index);
    }
    const lastExistingIndex = existingChapters.reduce((max, chapter) => Math.max(max, chapter.index), -Infinity);
    if (patch.chapters.some((chapter, position) => existingIndexes.has(chapter.index)
      || otherIndexes.has(chapter.index)
      || chapter.index <= lastExistingIndex
      || (position > 0 && chapter.index <= patch.chapters[position - 1].index))) return undefined;
    const nextChapters = [...existingChapters, ...patch.chapters].map((chapter) => ({ ...chapter }));
    return {
      ...cloneNovelOutline(outline),
      ...(patch.volumeId
        ? { volumes: outline.volumes.map((item) => item.id === patch.volumeId ? {
          ...item,
          chapters: nextChapters,
          ...(item.plannedChapterCount != null ? { plannedChapterCount: Math.max(item.plannedChapterCount, item.chapters.length + patch.chapters.length) } : {}),
        } : item) }
        : { chapters: nextChapters }),
      updatedAt: new Date().toISOString(),
    };
  }

  if (patch.op === 'update_selected_chapters') {
    const volume = patch.volumeId ? outline.volumes.find((item) => item.id === patch.volumeId) : undefined;
    if (patch.volumeId && !volume) return undefined;
    const currentChapters = getChapterPlans(outline, patch.volumeId);
    const selected = new Set(patch.chapterIndexes);
    const replacements = new Map(patch.chapters.map((chapter) => [chapter.index, chapter]));
    if (patch.chapters.length !== selected.size || patch.chapters.some((chapter) => !selected.has(chapter.index))) return undefined;
    if ([...selected].some((index) => !currentChapters.some((chapter) => chapter.index === index))) return undefined;
    if (currentChapters.some((chapter) => selected.has(chapter.index) && !replacements.has(chapter.index))) return undefined;
    const nextChapters = currentChapters.map((chapter) => selected.has(chapter.index)
        ? { ...(replacements.get(chapter.index) ?? chapter) }
        : { ...chapter });
    return {
      ...cloneNovelOutline(outline),
      ...(patch.volumeId ? { volumes: outline.volumes.map((item) => item.id === patch.volumeId ? { ...item, chapters: nextChapters } : item) } : { chapters: nextChapters }),
      updatedAt: new Date().toISOString(),
    };
  }

  if (patch.op === 'reorder_chapters') {
    const volume = patch.volumeId ? outline.volumes.find((item) => item.id === patch.volumeId) : undefined;
    if (patch.volumeId && !volume) return undefined;
    const currentChapters = getChapterPlans(outline, patch.volumeId);
    const chapterByIndex = new Map(currentChapters.map((chapter) => [chapter.index, chapter]));
    if (patch.chapterIndexes.length !== currentChapters.length || new Set(patch.chapterIndexes).size !== currentChapters.length || patch.chapterIndexes.some((index) => !chapterByIndex.has(index))) {
      return undefined;
    }
    const reordered = patch.chapterIndexes.map((index) => ({ ...chapterByIndex.get(index)! }));
    return {
      ...cloneNovelOutline(outline),
      ...(patch.volumeId ? { volumes: outline.volumes.map((item) => item.id === patch.volumeId ? { ...item, chapters: reordered } : item) } : { chapters: reordered }),
      updatedAt: new Date().toISOString(),
    };
  }

  return {
    ...cloneNovelOutline(outline),
    volumes: [
      ...outline.volumes.map((volume) => ({
        ...volume,
        chapters: volume.chapters.map((chapter) => ({ ...chapter })),
      })),
      ...patch.volumes.map((volume) => ({
        ...volume,
        chapters: volume.chapters.map((chapter) => ({ ...chapter })),
      })),
    ],
    updatedAt: new Date().toISOString(),
  };
}

export function countOutlineChanges(
  before: NovelOutline | undefined,
  after: NovelOutline,
): {
  addedVolumes: number;
  changedVolumes: number;
  deletedVolumes: number;
  addedChapters: number;
  changedChapters: number;
  deletedChapters: number;
  reorderedChapters: number;
} {
  const beforeVolumes = new Map((before?.volumes ?? []).map((volume) => [volume.id, volume]));
  let changedVolumes = 0;
  let addedVolumes = 0;
  let deletedVolumes = 0;
  let addedChapters = 0;
  let changedChapters = 0;
  let deletedChapters = 0;
  let reorderedChapters = 0;

  const beforeRoot = before?.chapters ?? [];
  const afterRoot = after.chapters ?? [];
  const beforeRootByIndex = new Map(beforeRoot.map((chapter) => [chapter.index, chapter]));
  for (const chapter of afterRoot) {
    const oldChapter = beforeRootByIndex.get(chapter.index);
    if (!oldChapter) addedChapters += 1;
    else if (JSON.stringify(oldChapter) !== JSON.stringify(chapter)) changedChapters += 1;
  }
  for (const chapter of beforeRoot) if (!afterRoot.some((item) => item.index === chapter.index)) deletedChapters += 1;
  const beforeRootOrder = beforeRoot.map((chapter) => chapter.index);
  const afterRootOrder = afterRoot.map((chapter) => chapter.index);
  if (beforeRootOrder.length === afterRootOrder.length && beforeRootOrder.some((index, position) => afterRootOrder[position] !== index)) {
    reorderedChapters += afterRootOrder.filter((index, position) => index !== beforeRootOrder[position]).length;
  }

  for (const volume of after.volumes) {
    const previous = beforeVolumes.get(volume.id);
    if (!previous) {
      addedVolumes += 1;
      addedChapters += volume.chapters.length;
      continue;
    }
    const beforeChapters = new Map(previous.chapters.map((chapter) => [chapter.index, chapter]));
    let volumeChanged = previous.title !== volume.title
      || previous.summary !== volume.summary
      || previous.plannedChapterCount !== volume.plannedChapterCount
      || previous.wordsPerChapter !== volume.wordsPerChapter
      || previous.tone !== volume.tone
      || previous.foreshadowing !== volume.foreshadowing
      || previous.handoff?.incoming !== volume.handoff?.incoming
      || previous.handoff?.outgoing !== volume.handoff?.outgoing
      || JSON.stringify(previous.handoff?.unresolvedThreads ?? []) !== JSON.stringify(volume.handoff?.unresolvedThreads ?? []);
    for (const chapter of volume.chapters) {
      const oldChapter = beforeChapters.get(chapter.index);
      if (!oldChapter) {
        addedChapters += 1;
      } else if (oldChapter.title !== chapter.title || oldChapter.goal !== chapter.goal || oldChapter.sceneEnd !== chapter.sceneEnd
        || oldChapter.characterChange !== chapter.characterChange
        || oldChapter.foreshadowing !== chapter.foreshadowing
        || oldChapter.endingHook !== chapter.endingHook) {
        changedChapters += 1;
      }
      if (!oldChapter || oldChapter.title !== chapter.title || oldChapter.goal !== chapter.goal || oldChapter.sceneEnd !== chapter.sceneEnd
        || oldChapter.characterChange !== chapter.characterChange
        || oldChapter.foreshadowing !== chapter.foreshadowing
        || oldChapter.endingHook !== chapter.endingHook) {
        volumeChanged = true;
      }
    }
    for (const chapter of previous.chapters) {
      if (!volume.chapters.some((item) => item.index === chapter.index)) deletedChapters += 1;
    }
    const previousOrder = previous.chapters.map((chapter) => chapter.index);
    const nextOrder = volume.chapters.map((chapter) => chapter.index);
    if (previousOrder.length === nextOrder.length && previousOrder.some((index, position) => nextOrder[position] !== index)) {
      reorderedChapters += nextOrder.filter((index, position) => index !== previousOrder[position]).length;
    }
    if (volumeChanged) changedVolumes += 1;
  }

  for (const volume of before?.volumes ?? []) {
    if (!after.volumes.some((item) => item.id === volume.id)) {
      deletedVolumes += 1;
      deletedChapters += volume.chapters.length;
    }
  }

  return { addedVolumes, changedVolumes, deletedVolumes, addedChapters, changedChapters, deletedChapters, reorderedChapters };
}
